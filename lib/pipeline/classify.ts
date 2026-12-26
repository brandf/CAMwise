// pipeline/classify.ts — the classifier port (V4.4).
//
// A faithful port of step_to_vcarve.py (the Python classifier)
// against the typed OcctKernel API — never raw OCCT classes.
// Same behaviour: same layers, same plans (the plan itself is
// V4.6; the classifier only attaches the time-estimate inputs),
// same numbers, same flags, same DXF (by canonical signature),
// same report. The main() monolith is reproduced, not
// refactored: the orientation search (V4.5) keeps treating it
// as a black-box oracle, and the Python side stays the fallback
// while the TS classifier runs side-by-side and its outputs are
// diffed against Python's on every parity-suite job.
//
// Scope of this stage (V4.4): import a STEP, classify each
// solid as-is (no per-part transforms — V4.5; no auto-orient —
// V4.5; no toolplan — V4.6; no layout — V4.6), and write the
// per-part artifacts (manifest.json, <stem>.dxf, report.md,
// manifest.txt) plus the job (job.json + byte-identical
// manifest.json). Later-stage Job fields are explicit
// not-yet-run values (nulls — see lib/model/job.ts).
//
// Three pure helpers live here temporarily and are re-homed by
// the stage that owns them — they are the classifier's input,
// not its logic:
//   suggestMaterial  -> layout (V4.5, DONE: the classifier
//                      imports it from layout.ts — the same
//                      formula; only the caller differs, raw
//                      bounds here vs required extents there)
//   parseMaterial / pruneReason -> orient search (V4.5, DONE:
//                      lib/pipeline/orient.ts)
//   orderEntries     -> toolplan (V4.5, DONE: the classifier
//                      imports it from toolplan.ts)
// Each is marked with its re-home target. Moving one is a
// cut-and-paste; the parity suite proves the move.
//
// Known follow-ups (filed in docs-v4/classifier-port.md):
//   1. Rotated-classification parity: classify after a
//      kernel.transform rotation (the spike proved the bbox
//      swap, not classification-after-rotation).
//   2. exportStep stdout isolation (kernel worker) — not
//      needed here: the classifier never exports STEP (the
//      per-part STEPs are V4.5's, via multi_part).

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, basename } from "node:path";
import type {
  Kernel,
  ShapeHandle,
  Vec3,
  BoundingBox,
  SurfaceKind,
  CurveKind,
} from "../kernel/index.ts";
import {
  fmt,
  pyRound,
  pyMod,
  pyFormatFixed,
  pointInPolygon,
  polyArea,
  polySignedArea,
  distToPolyBoundary,
  segEnds,
  reverseSegs,
  segsPerimeter,
  segsBbox,
  loopShrink,
  filletedTipArcs,
  hairpinArcFactor,
  concaveNotchShrink,
  kinkedChildContour,
  contourFactors,
  pocketNotches,
  spliceCandidateNotches,
  filledTipArcs,
  filledTrimEvents,
  filledKinkContour,
  pocketFilledCollapseSteps,
  sharesEdge,
  unionBoundingBoxes,
  surfaceTopHeightfieldMinZ,
  validateFinishBoundary,
  nurbsSurfacePoint,
  type FinishBoundary,
  offsetLoop,
  offsetLoopAll,
  loopCollapseMm,
  loopLobeCollapseMm,
  loopLobeInradiusMm,
  loopOutwardMaxMm,
  loopTrimEvents,
  profileFirstSegRecord,
  profileFirstSegRevRecord,
  loopInwardMaxMm,
  profileFirstSegPwRecord,
  loopFormBandsMm,
  loopPoints,
  dist,
  areaOf,
  segPoints,
  type ClassSeg,
  type Pt,
  type Seg,
  type PocketNotch,
  type FinishSurface,
  solidBoundingBox,
  vcarveFlatStats,
  partialMinSpanMm,
  partialRoundoverMinSpanMm,
  type PartialChamferSpan,
  type PartialRoundoverSpan,
  assemble,
  measureDogboneCorners,
  engravingStrokeLengthMm,
  engravingStrokeDistanceMm,
  engravingStrokeSamplePoints,
  ENGRAVING_MAX_WIDTH_MM,
  ENGRAVING_MAX_DEPTH_MM,
  type EngravingArc,
  type EngravingProfile,
  type EngravingRecord,
  type EngravingToolKind,
} from "../geometry/index.ts";
import { writeDxf, type DxfEntity } from "../geometry/index.ts";
import { parseMaterial, pruneReason, analyzeOrientation, orientSolid, autoOrientChoices, applyAutoOrientChoice } from "./orient.ts";
import { islandStepPairsMm, profileFilletedStepRegions } from "./shared_step_regions.ts";
import {
  orderEntries, toolplanSettings, vcarveFlatEndmillDiaMm, makeEndmill,
} from "./toolplan.ts";
import {
  plausibleRecordPoint,
  sanitizeDescriptorsInPlace,
  sanitizeMergedSums,
} from "./descriptors.ts";
import { sanitizeLoopRings, sanitizeNotches } from "./nested_bbox.ts";
import { suggestMaterial, suggestedMaterialWarning, type BedDims } from "./layout.ts";
import { mergeVCarveStats } from "./vcarve_stats_sanitize.ts";
import { sanitizeVCarveStatsInPlace } from "./vcarve_stats_sanitize.ts";
import type {
  Job,
  JobLayer,
  LayerEstimate,
  LoopRingFit,
  IslandRecord,
  ChildOuterRecord,
  FacingSegTuple,
  ThroughCutLoopRecord,
  OutlineSegRecord,
  LayerOperation,
  PartInfo,
  HoleInfo,
  BottomFeature,
  BottomOutline,
  MaterialSpec,
  SuggestedMaterial,
  JobOutput,
  OrientationChoiceRecord,
} from "../model/index.ts";
import { distToBottomOutline, pointInBottomOutline, pointInOutlinePolygon, writeJob, type JobDir } from "../model/index.ts";
import { compareRelPaths } from "../model/index.ts";
import type { ChamferFlyConfig, CountersinkFlyConfig, DogboneReliefConfig, EngravingFlyConfig, InlayPairConfig, ResolvedConfig, RoundoverFlyConfig, ThreadMillingConfig, ThreadMillingRecord, ToolCrib, ToolplanConfig } from "../model/index.ts";
import { roundoverPassCount, pocketFloorPassCount, roundoverRadiusBitPlacement, parseThreadSpec } from "../model/index.ts";
import { CamwiseError, progress, throwIfCancelled, yieldToEventLoop } from "../model/index.ts";

// ---------------------------------------------------------------------
// Options and results
// ---------------------------------------------------------------------

/** Options for one classification run (the CLI flags + config
 * the Python classifier reads; V4.7 wires the config-model
 * gaps — maxDrill and postMethodOverrides have no
 * ResolvedConfig field yet, so they take the Python defaults
 * unless the caller passes them). */
export interface ClassifyOptions {
  /** Z grouping tolerance, mm (default 0.01). */
  tol?: number;
  /** Flag features smaller than this, mm (default 0.0 = off). */
  minTool?: number;
  /** Cylinders wider than this are pockets/profile, not drills
   * (default 20.0). */
  maxDrill?: number;
  /** Comma list of operations to emit (drill,pocket,profile);
   * "" (default) emits all. */
  only?: string;
  /** Material WxDxT spec (CLI wins over config); null = none
   * given, suggest a sheet instead. */
  material?: string | null;
  /** B8 (V4.25): defer the material fit-or-error to the
   * caller. The stages multi-part path sets this: classify()
   * is a pre-pass there, and orient() decides fit per part in
   * the SEARCHED orientation — the as-is check would kill
   * parts the search lays flat (Bartop P01/P02 are 518 mm
   * tall as-is, 19.05 mm searched). The single-part path and
   * the search oracle leave it off: their fit check is the
   * authority (a single part that does not fit has no partial
   * job; the oracle only classifies orientations that
   * survived the prune). Default false. */
  deferMaterialFit?: boolean;
  /** config "post_method_overrides": "kind/location" -> method. */
  postMethodOverrides?: Record<string, string>;
  /** full (default): DXF + manifest + report. check: classify
   * + counts only, write nothing. dxf: DXF + report, no
   * manifest. manifest: manifest + report, no DXF. */
  mode?: "full" | "check" | "dxf" | "manifest";
  /** Auto-detect the prismatic axis and best side up, rotate /
   * flip the first solid before classifying (auto_orient.py,
   * --auto-orient). Ambiguous parts classify as-is with an
   * AUTO-ORIENT AMBIGUOUS flag first. */
  autoOrient?: boolean;
  /** B15 (V4.25): the recorded answer to an AUTO-ORIENT
   * AMBIGUOUS question — which side faces up ("+X" | "-X" |
   * "+Y" | "-Y" | "+Z" | "-Z") or "as-is" to keep the modelled
   * orientation (--orient-choice). Only the options the
   * ambiguity offers are accepted; anything else is refused
   * with a named usage_error. A choice with autoOrient false,
   * or on an unambiguous decision, is refused the same way —
   * a choice that silently did nothing would be worse than no
   * choice. Null (default) leaves the as-is guess in place,
   * labeled a GUESS in the flag. */
  autoOrientChoice?: string | null;
  /** B4 (V4.25): bottom-align the single solid before
   * classifying — translate it so its z_min is 0. The
   * single-part path has no orient step, so without this the
   * job publishes the STEP's raw Z frame (z_top = raw zmax,
   * floor_z = raw floor Z) while the generator / sim / post
   * all assume the B16 bottom-aligned frame (part bottom = 0).
   * The multi-part path must NOT pass this: orient() matches
   * searched solids against the job's RAW part.stock bboxes,
   * and its own bottom-align + re-classify already normalizes.
   * Translating the solid (rather than shifting fields after
   * classify) regenerates flags / post_process text / floor_z /
   * z_top / stock consistently, exactly as orient's
   * re-classification does. A solid already at z_min 0 is left
   * untouched (no kernel call at all). */
  normalizeZ?: boolean;
  /** B14 (V4.25): the machine's bed, for the absurd-suggestion
   * warning on the report's Material line. Null / absent =
   * bed unknown — the bed leg is skipped, the thickness leg
   * still runs. The CLI threads the loaded machine's bed in;
   * direct callers pass it when they know it. */
  bed?: BedDims | null;
  /** Cancellation for the server's in-process runs (V4.10
   * slice C): checked per solid below. Absent on the CLI. */
  signal?: AbortSignal | null;
  /** V-carve detection (v428vcarvedetect): true/absent =
   * propose a VCARVE layer for a tapered-wall pocket whose
   * walls match a sane V-bit (vcarve_detected flag); false =
   * opt out, prior classification byte-identical. Resolved
   * from config vcarve.detect in classifySolids. */
  vcarveDetect?: boolean;
  /** The run's toolplan config, for the detected v-carve
   * layer's flat-clearing endmill choice + stats (the
   * planner's standard sizes). Null/absent = the planner
   * defaults via the resolved config in classifySolids. */
  toolplan?: ToolplanConfig | null;
  /** V-carve inlay pair (v428inlaypair): the named pair
   * parameters when opted in (config vcarve.inlay object),
   * null/absent = no pairing, plain classification
   * byte-identical. Resolved from config in classifySolids. */
  vcarveInlay?: InlayPairConfig | null;
  /** Boundary-controlled finish raster (v428boundaryraster):
   * true = derive the classified trim boundary for each
   * sculpted finish face and carry it on the surface record
   * (the raster segments to it); false/absent = whole-patch
   * raster, no record, byte-identical. Resolved from config
   * finish_boundary_raster in classifySolids. */
  finishBoundaryRaster?: boolean;
  /** Constant-scallop finish (v428scallop): the named
   * scallop target (mm) carried on each sculpted finish
   * surface record (the raster adapts row spacing to it);
   * null/absent = fixed-stepover raster, no record,
   * byte-identical. Resolved from config
   * finish_constant_scallop_mm in classifySolids. */
  finishConstantScallopMm?: number | null;
  /** Modeled edge chamfer fly (v428chamferdetect): the
   * opt-in config when fly=true, null/absent = off and
   * classification byte-identical. Resolved from config
   * chamfer in classifySolids. */
  chamferFly?: ChamferFlyConfig | null;
  /** Modeled hole countersink fly (v428countersinkfly):
   * the opt-in config when fly=true, null/absent = off
   * and classification byte-identical. Resolved from
   * config countersink in classifySolids. */
  countersinkFly?: CountersinkFlyConfig | null;
  /** Modeled top outer-edge roundover fly
   * (v428roundoverfly): the opt-in config when
   * fly=true, null/absent = off and classification
   * byte-identical. Resolved from config roundover in
   * classifySolids. */
  roundoverFly?: RoundoverFlyConfig | null;
  /** Dogbone/T-bone inside-corner relief
   * (v428dogbonerelief): the opt-in config when
   * fly=true, null/absent = off and classification
   * byte-identical. Resolved from config dogbone_relief
   * in classifySolids. */
  dogboneRelief?: DogboneReliefConfig | null;
  /** Internal thread milling (v428threadmilling): the
   * opt-in config when fly=true, null/absent = off and
   * classification byte-identical. Resolved from config
   * thread_milling in classifySolids. */
  threadMilling?: ThreadMillingConfig | null;
  /** Modeled engraving groove fly (v428engraving):
   * the opt-in config when fly=true, null/absent =
   * off and classification byte-identical. Resolved
   * from config engraving in classifySolids. */
  engravingFly?: EngravingFlyConfig | null;
  /** The run's tool crib, for the chamfer V-bit search
   * (a crib v-bit flies; no crib/config bit = named
   * chamfer_not_flown, never invented). Null/absent =
   * the default crib (endmills only, no V-bit). */
  toolCrib?: ToolCrib | null;
}

/** One layer in a per-part manifest (the Python manifest's
 * layer dict). The job's JobLayer adds `part` and the
 * P<part>__ prefix on `layer`. A finish layer (V4.15) carries
 * no DXF loops — its geometry is the `surface` payload; it has
 * segment_count 0. */
export interface PartManifestLayer {
  layer: string;
  operation: LayerOperation;
  start_depth: number;
  cut_depth: number;
  segment_count: number;
  centres?: [number, number][];
  diameter?: number;
  floor_z?: number;
  depth_total?: number;
  depends_on?: string;
  est: LayerEstimate;
  /** V4.15: the sculpted surface this layer finishes. Present
   * only on finish layers. */
  surface?: FinishSurface;
}

/** One post-processing entry (the Python manifest's
 * post_process list). */
export interface PostProcessEntry {
  feature: string;
  location: string;
  params: string;
  method: string;
  tool: string;
  step: string;
  cnc_alternative: string | null;
  count?: number;
}

/** The per-part manifest (step_to_vcarve.py's manifest.json). */
export interface PartManifest {
  source_step: string;
  units: "mm";
  material: MaterialSpec | null;
  suggested_material: SuggestedMaterial | null;
  stock: {
    x_min: number;
    y_min: number;
    x_max: number;
    y_max: number;
    z_min: number;
    z_max: number;
    thickness: number;
  };
  z_top: number;
  cut_order: ["drill", "pocket", "profile"];
  layers: PartManifestLayer[];
  holes: HoleInfo[];
  pocket_count: number;
  /** The second-side census (v428bottomcensus): bottom-side
   * pockets/drills named with type/footprint/depth. Present
   * only when the part has bottom features — a one-sided
   * manifest is byte-identical to before (V4.17 pattern). */
  bottom_features?: BottomFeature[];
  post_process: PostProcessEntry[];
  flags: string[];
}

/** What one classification run produced (per part, plus the
 * assembled job when a job dir was requested). */
export interface ClassifyResult {
  job: Job;
  /** Per-part manifests, in part order. */
  parts: PartManifest[];
  /** Per-part DXF entity lists (parallel to parts), in the
   * Python dxf_layers insertion order. */
  dxfs: Map<string, ClassSeg[]>[];
}

// ---------------------------------------------------------------------
// Re-homed pure helpers (see the header: each names its owner)
// ---------------------------------------------------------------------

/** Convert a layer → segments map to DXF entities (the
 * classifier's ClassSeg → DxfEntity mapping, shared with the
 * merged DXF in multipart.ts — one definition, so the merged
 * DXF's signature matches the per-part DXFs'). A poly segment
 * becomes an LWPOLYLINE, closed only when the chain actually
 * closes (its endpoints coincide — B20); onPoly fires once per
 * segment (the classifier appends its SPLINE flag there — the
 * merge does not, its flags already carry it). Layer names are
 * the map's insertion order. */
export function segmentsToDxfEntities(
  layers: Map<string, ClassSeg[]>,
  onPoly?: (layer: string) => void,
): { ents: DxfEntity[]; layerNames: string[] } {
  const ents: DxfEntity[] = [];
  const layerNames: string[] = [];
  for (const [name, segs] of layers) {
    layerNames.push(name);
    for (const s of segs) {
      if (s.kind === "line") {
        ents.push({ type: "LINE", layer: name, x1: s.p1.x, y1: s.p1.y, x2: s.p2.x, y2: s.p2.y });
      } else if (s.kind === "circle") {
        ents.push({ type: "CIRCLE", layer: name, cx: s.c.x, cy: s.c.y, r: s.r });
      } else if (s.kind === "arc") {
        ents.push({ type: "ARC", layer: name, cx: s.c.x, cy: s.c.y, r: s.r, a0: s.a0, a1: s.a1 });
      } else {
        // B20: closed only when the chain actually closes — its
        // endpoints coincide within the 0.01 mm tolerance
        // `assemble` uses to decide closed-ness (loops.ts). An
        // open discretised edge (one of SlingShot's 8 FACING
        // chains) was written closed, and the gadget selects
        // closed vectors; a genuinely closed edge (first point
        // repeated at the end) still closes. A degenerate
        // one-point poly has no chain to close.
        const pts = s.pts;
        const closed = pts.length >= 2 && dist(pts[0]!, pts[pts.length - 1]!) < 0.01;
        ents.push({ type: "LWPOLYLINE", layer: name, pts: s.pts, closed });
        onPoly?.(name);
      }
    }
  }
  return { ents, layerNames };
}

/** Python's f"{diff:.0%}" — a percentage with 0 decimals,
 * round-half-even. */
function fmtPct(x: number): string {
  return `${pyFormatFixed(x * 100, 0)}%`;
}

/** Python's str() of a build123d Vector: "Vector: (X=1.234,
 * Y=5.678, Z=9.012)" — raw floats in shortest form, ".0"
 * for integral values. Only used in flag text. */
function formatVec(v: Vec3): string {
  const num = (n: number): string => {
    if (Object.is(n, -0)) return "-0.0";
    const s = String(n);
    return s.includes(".") || s.includes("e") ? s : `${s}.0`;
  };
  return `Vector: (X=${num(v.x)}, Y=${num(v.y)}, Z=${num(v.z)})`;
}

/** The OCP GeomAbs enum name for a surface kind, as Python's
 * str() prints it — e.g. "GeomAbs_SurfaceType.
 * GeomAbs_SurfaceOfExtrusion". Only the freeform branch uses
 * it (as the post-processing params / flag text). */
function geomAbsName(kind: SurfaceKind): string {
  const map: Record<SurfaceKind, string> = {
    plane: "GeomAbs_Plane",
    cylinder: "GeomAbs_Cylinder",
    cone: "GeomAbs_Cone",
    sphere: "GeomAbs_Sphere",
    torus: "GeomAbs_Torus",
    bspline: "GeomAbs_BSplineSurface",
    bezier: "GeomAbs_BezierSurface",
    revolution: "GeomAbs_SurfaceOfRevolution",
    extrusion: "GeomAbs_SurfaceOfExtrusion",
    offset: "GeomAbs_OffsetSurface",
    other: "GeomAbs_OtherSurface",
  };
  return `GeomAbs_SurfaceType.${map[kind]}`;
}

// ---------------------------------------------------------------------
// Dependency-aware cut order (toolplan.py order_entries)
// ---------------------------------------------------------------------

// ---------------------------------------------------------------------
// Kernel-touching extraction (the OCP edge/face reading, ported
// from step_to_vcarve.py's OCP helpers onto the Kernel interface)
// ---------------------------------------------------------------------

/** One face, read once up front: the classifier works from
 * these records, never re-reading the kernel per question. */
interface FaceRec {
  handle: ShapeHandle;
  kind: SurfaceKind;
  /** Oriented normal at the centre (surfaceNormal at the
   * centre's UV — surfaceData's plane normal ignores
   * orientation, so it is never used for direction). Only
   * planar faces are ever read for direction; other kinds
   * carry the normal at the centre UV anyway. */
  normal: Vec3;
  /** Python's f.center(): centre of mass for planar faces,
   * the UV-box-centre surface point for non-planar ones. */
  center: Vec3;
  area: number;
  bbox: BoundingBox;
  /** Centre Z (the face's Z level). */
  z: number;
  /** Centre UV (the (u, v) `normal` was read at — the UV-box
   * centre for non-planar faces, the centre-of-mass UV for
   * planar ones). V4.15: the finish layer orients the NURBS
   * normal against `normal` at this UV. */
  centerUv: [number, number];
  outer: ShapeHandle;
  inners: ShapeHandle[];
}

/** Read every face of one solid into FaceRecs, in kernel
 * order (the Python face-walk order: solid.faces()). The
 * outer wire is identified GEOMETRICALLY (the wire whose
 * sampled outline encloses the largest area): the kernel's
 * outerWire() returns a fresh handle that never ===-matches
 * a getSubShapes(face, "wire") handle, so handle equality
 * cannot identify it (found on container P01: the Z 6.00
 * floor's single wire read as an inner wire, producing a
 * spurious POCKET INNER WIRE flag). For a planar face the
 * largest-area wire is the outer wire; the rest are holes. */
async function readFaces(kernel: Kernel, solid: ShapeHandle, signal?: AbortSignal | null): Promise<FaceRec[]> {
  const out: FaceRec[] = [];
  let n = 0;
  for (const fh of kernel.getSubShapes(solid, "face")) {
    // Yield every 16 faces (V4.10 slice C): each face is
    // several WASM calls (~2-7ms), so 16 faces is ~30-110ms
    // of synchronous work between turns — the cancel handler
    // gets to run, and the abort check below fires mid-solid
    // instead of after the whole solid (~2s on Kookabus P02).
    if ((n++ & 15) === 0) {
      throwIfCancelled(signal);
      await yieldToEventLoop();
    }
    const kind = kernel.surfaceType(fh);
    // Python's f.center() (build123d Face.center, CenterOf.GEOMETRY):
    // the centre of mass for PLANAR faces, but the surface point
    // at the UV-box centre for non-planar ones (BRepGProp_Face
    // at mid-UV). The two diverge badly on a closed skirt: the
    // real-container BSpline roundover's centre of mass is the
    // part centre (44.35,44.35,2.19) while the UV-centre point
    // is on the skirt (22.85,44.35,1.5) — and _locate_feature
    // (outer edge vs pocket floor) reads the centre, so the
    // wrong one flips "sculpted surface / outer bottom edge"
    // to "tapered wall / pocket floor (Z 3.00)".
    const center =
      kind === "plane"
        ? kernel.getSurfaceCenterOfMass(fh)
        : (() => {
            const uv = kernel.uvBounds(fh);
            return kernel.surfacePoint(fh, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2);
          })();
    const uv = kernel.uvFromPoint(fh, center);
    const normal = kernel.surfaceNormal(fh, uv.u, uv.v);
    const wires = kernel.getSubShapes(fh, "wire");
    let outer = wires[0]!;
    let bestArea = -1;
    for (const w of wires) {
      const a = Math.abs(polyArea(wireSamplePoints(kernel, w)));
      if (a > bestArea) {
        bestArea = a;
        outer = w;
      }
    }
    out.push({
      handle: fh,
      kind,
      normal,
      center,
      area: kernel.getSurfaceArea(fh),
      bbox: kernel.getBoundingBox(fh),
      z: center.z,
      centerUv: [uv.u, uv.v],
      outer,
      inners: wires.filter((w) => w !== outer),
    });
  }
  return out;
}

/** The oriented ends of an edge: the curve's first/last
 * points, swapped when the edge orientation is reversed
 * (build123d's e.start_point()/e.end_point() already account
 * for orientation; the kernel's curvePointAtParam does not). */
function edgeOrientedEnds(kernel: Kernel, edge: ShapeHandle): [Vec3, Vec3] {
  const { first, last } = kernel.curveParameters(edge);
  const a = kernel.curvePointAtParam(edge, first);
  const b = kernel.curvePointAtParam(edge, last);
  return kernel.shapeOrientation(edge) === "reversed" ? [b, a] : [a, b];
}

/** Exact 2D segments for an edge lying in a plane parallel
 * to XY (step_to_vcarve.py edge_segments). Line: the curve's
 * endpoints. Circle: a full circle when the parameter span is
 * >= 2pi - 0.01, else an arc whose angles are the GLOBAL XY
 * angles of the true endpoints (ad.Value), not the raw curve
 * parameters — the parameters live in the circle's local
 * frame, and when that frame is mirrored the raw angles land
 * in the opposite quadrant. The span is read CCW from a0 to
 * a1, chosen by matching the true parameter span. Anything
 * else (spline, ellipse): 25-point polyline, flagged upstream. */
function edgeSegments(kernel: Kernel, edge: ShapeHandle): ClassSeg[] {
  const kind: CurveKind = kernel.curveType(edge);
  const { first, last } = kernel.curveParameters(edge);
  if (kind === "line") {
    const a = kernel.curvePointAtParam(edge, first);
    const b = kernel.curvePointAtParam(edge, last);
    return [{ kind: "line", p1: { x: a.x, y: a.y }, p2: { x: b.x, y: b.y } }];
  }
  if (kind === "circle") {
    const data = kernel.curveData(edge);
    if (data.kind !== "circle") return [];
    const { center, radius: r } = data;
    const cx = center.x;
    const cy = center.y;
    const span = Math.abs(last - first);
    if (span >= 2 * Math.PI - 0.01) {
      return [{ kind: "circle", c: { x: cx, y: cy }, r }];
    }
    const v0 = kernel.curvePointAtParam(edge, first);
    const v1 = kernel.curvePointAtParam(edge, last);
    const g0 = (Math.atan2(v0.y - cy, v0.x - cx) * 180) / Math.PI;
    const g1 = (Math.atan2(v1.y - cy, v1.x - cx) * 180) / Math.PI;
    const spanDeg = (span * 180) / Math.PI;
    const ccw = pyMod(g1 - g0, 360);
    if (Math.abs(ccw - spanDeg) < 1.0 || Math.abs(ccw - spanDeg - 360.0) < 1.0) {
      return [{ kind: "arc", c: { x: cx, y: cy }, r, a0: g0, a1: g1 }];
    }
    return [{ kind: "arc", c: { x: cx, y: cy }, r, a0: g1, a1: g0 }];
  }
  // Spline / ellipse / anything else: discretise, flag upstream.
  const pts: Pt[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    // Python's parameter form: p0 + (p1-p0)*i/n (multiply then
    // divide) — NOT (i/n) first; the two differ by 1 ULP, and
    // the profile tie-break on eight_parts P03 was decided by
    // exactly 1 ULP in the sampled-polygon area (pre-fuse;
    // that pick is the fuse-failure fallback now, and the
    // sampled areas feed other quantities too).
    const p = first + ((last - first) * i) / n;
    const v = kernel.curvePointAtParam(edge, p);
    pts.push({ x: v.x, y: v.y });
  }
  return [{ kind: "poly", pts }];
}

/** A wire's edges in CONNECTION order (what build123d's
 * Wire.edges() returns via BRepTools_WireExplorer): start at
 * the first stored edge and repeatedly take the unused edge
 * whose ORIENTED start meets the current edge's oriented end
 * (orientation from shapeOrientation — forward: curve
 * first->last; reversed: last->first). The kernel's
 * getSubShapes(wire, "edge") returns the STORED order, which
 * is not the traversal order: on eight_parts P03 the stored
 * order is [left, bottom, right, top] (a CW chain) while the
 * connected order is [left, top, right, bottom] (CCW) — and
 * every LINE in the DXF came out reversed, breaking the
 * canonical signature while the geometry was identical. The
 * raw occt-wasm API exposes no WireExplorer, so the chaining
 * is done here from the oriented endpoints. */
function wireEdgesOrdered(kernel: Kernel, wire: ShapeHandle): ShapeHandle[] {
  const stored = kernel.getSubShapes(wire, "edge");
  if (stored.length <= 1) return stored;
  const oriented = stored.map((e) => {
    const { first, last } = kernel.curveParameters(e);
    const p0 = kernel.curvePointAtParam(e, first);
    const p1 = kernel.curvePointAtParam(e, last);
    const reversed = kernel.shapeOrientation(e) === "reversed";
    return { e, start: reversed ? { x: p1.x, y: p1.y } : { x: p0.x, y: p0.y }, end: reversed ? { x: p0.x, y: p0.y } : { x: p1.x, y: p1.y } };
  });
  const used = new Array<boolean>(stored.length).fill(false);
  const order: ShapeHandle[] = [];
  let cur = 0;
  used[0] = true;
  order.push(stored[0]!);
  while (order.length < stored.length) {
    const end = oriented[cur]!.end;
    let next = -1;
    for (let i = 0; i < stored.length; i++) {
      if (used[i]) continue;
      const s = oriented[i]!.start;
      if (Math.hypot(s.x - end.x, s.y - end.y) < 1e-6) {
        next = i;
        break;
      }
    }
    if (next === -1) {
      // No edge continues the chain (degenerate wire) — take
      // the first unused edge in stored order rather than
      // dropping the rest.
      next = used.findIndex((u) => !u);
    }
    used[next] = true;
    order.push(stored[next]!);
    cur = next;
  }
  return order;
}

/** Chain a wire's edges into one segment list, in wire order
 * (step_to_vcarve.py wire_segments). Orientation is decided by
 * the SEGMENT's ends, not the edge's: edgeSegments returns the
 * curve's parametrisation direction, which is opposite the wire
 * direction when the edge orientation is REVERSED. The first
 * edge is oriented by the closing check (it must meet the
 * final exit point). */
function wireSegments(kernel: Kernel, wire: ShapeHandle): ClassSeg[] {
  const segs: ClassSeg[] = [];
  const edges = wireEdgesOrdered(kernel, wire);
  let prevEnd: Pt | null = null;
  let firstEdgeSegs: ClassSeg[] | null = null;
  for (let k = 0; k < edges.length; k++) {
    const e = edges[k]!;
    let es = edgeSegments(kernel, e);
    if (k === 0) firstEdgeSegs = es;
    const entry = prevEnd;
    if (prevEnd !== null && es.length) {
      const ss = segEnds(es[0]!)[0];
      const se = segEnds(es[es.length - 1]!)[1];
      const dSs = Math.hypot(ss.x - prevEnd.x, ss.y - prevEnd.y);
      const dSe = Math.hypot(se.x - prevEnd.x, se.y - prevEnd.y);
      if (dSe < dSs - 1e-9) es = reverseSegs(es);
    }
    segs.push(...es);
    if (es.length) {
      // Exit endpoint: the end of the last segment farthest
      // from the entry point. For a reversed arc the exit is
      // the point at a0, not a1 (the arc's angles are never
      // swapped), so the far-endpoint test, not the stored
      // end, is the ground truth.
      const [a0, a1] = segEnds(es[es.length - 1]!);
      if (entry === null) {
        prevEnd = a1;
      } else {
        const d0 = Math.hypot(a0.x - entry.x, a0.y - entry.y);
        const d1 = Math.hypot(a1.x - entry.x, a1.y - entry.y);
        prevEnd = d0 > d1 ? a0 : a1;
      }
    }
  }
  // First edge: orient by the closing check (it must meet prev_end).
  if (firstEdgeSegs !== null && prevEnd !== null && edges.length > 1) {
    const n0 = firstEdgeSegs.length;
    const ss = segEnds(segs[0]!)[0];
    const se = segEnds(segs[n0 - 1]!)[1];
    const dSs = Math.hypot(ss.x - prevEnd.x, ss.y - prevEnd.y);
    const dSe = Math.hypot(se.x - prevEnd.x, se.y - prevEnd.y);
    if (dSe < dSs - 1e-9) {
      // The first edge's segments are at the head of segs.
      segs.splice(0, n0, ...reverseSegs(segs.slice(0, n0)));
    }
  }
  return segs;
}

/** Sample points around a wire for containment / area tests
 * (step_to_vcarve.py wire_sample_points, 12 per edge).
 * Each edge's samples are oriented to the wire direction;
 * without this, phantom chords between non-adjacent edge
 * samples corrupt point-in-polygon and distance tests. The
 * samples are the curve's parameter samples (i/12 of the way,
 * NOT including the endpoint); the first edge is oriented by
 * the closing check. */

/** Boundary-controlled finish (v428boundaryraster): derive
 * the classified finish boundary from a sculpted face's trim
 * wires — outer + inner wires sampled (~1 mm spacing) and
 * projected to UV, the smallest honest boundary record the
 * classifier data supports. Trust checks: every projected
 * vertex re-evaluates onto its wire point (< 0.1 mm, so a
 * projection snap to another sheet refuses), and the polygon
 * passes validateFinishBoundary (simple, inside the patch
 * UV rect, inners inside outer). Any failure returns the
 * reason by name and the caller falls back to the
 * whole-patch raster with a flag — never a guessed boundary,
 * never silently clipped required coverage. */
function deriveFinishBoundary(
  kernel: Kernel, face: FaceRec, surface: FinishSurface,
): { boundary: FinishBoundary; excludedUvPct: number } | { boundary: null; reason: string } {
  const sampleWire = (wire: ShapeHandle): [number, number][] => {
    const pts: [number, number][] = [];
    for (const e of wireEdgesOrdered(kernel, wire)) {
      const { first, last } = kernel.curveParameters(e);
      const reversed = kernel.shapeOrientation(e) === "reversed";
      const len = kernel.curveLength(e);
      const n = Math.max(4, Math.min(256, Math.ceil(len / 1.0)));
      for (let i = 0; i < n; i++) {
        const t = i / n;
        const param = reversed ? last + (first - last) * t : first + (last - first) * t;
        const p = kernel.curvePointAtParam(e, param);
        const { u, v } = kernel.uvFromPoint(face.handle, p);
        if (!Number.isFinite(u) || !Number.isFinite(v)) {
          throw new Error("trim wire point does not project to UV");
        }
        const back = nurbsSurfacePoint(surface.nurbs, u, v).point;
        if (Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z) > 0.1) {
          throw new Error("trim wire UV projection does not re-evaluate onto the wire");
        }
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(u - prev[0], v - prev[1]) > 1e-12) pts.push([u, v]);
      }
    }
    // Drop a closing duplicate of the first vertex.
    if (pts.length > 1) {
      const first = pts[0]!, lastPt = pts[pts.length - 1]!;
      if (Math.hypot(first[0] - lastPt[0], first[1] - lastPt[1]) < 1e-12) pts.pop();
    }
    return pts;
  };
  try {
    const boundary: FinishBoundary = {
      source: "classified_trim",
      outer: sampleWire(face.outer),
      inners: face.inners.map((w) => sampleWire(w)),
    };
    validateFinishBoundary({ ...surface, boundary });
    const area = (poly: [number, number][]) => {
      let a = 0;
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i]!;
        const [x2, y2] = poly[(i + 1) % poly.length]!;
        a += x1 * y2 - x2 * y1;
      }
      return Math.abs(a / 2);
    };
    const rect = Math.abs((surface.uv[1] - surface.uv[0]) * (surface.uv[3] - surface.uv[2]));
    const inside = area(boundary.outer) - boundary.inners.reduce((acc, p) => acc + area(p), 0);
    return { boundary, excludedUvPct: rect > 0 ? 100 * (1 - inside / rect) : 0 };
  } catch (e) {
    return { boundary: null, reason: e instanceof Error ? e.message : String(e) };
  }
}

function wireSamplePoints(kernel: Kernel, wire: ShapeHandle, perEdge = 12): Pt[] {
  const raw: Pt[][] = [];
  for (const e of wireEdgesOrdered(kernel, wire)) {
    let ep: Pt[];
    try {
      const { first, last } = kernel.curveParameters(e);
      ep = [];
      for (let i = 0; i < perEdge; i++) {
        // Python's parameter form: p0 + (p1-p0)*i/per_edge
        // (multiply then divide) — see edgeSegments above.
        const v = kernel.curvePointAtParam(e, first + ((last - first) * i) / perEdge);
        ep.push({ x: v.x, y: v.y });
      }
    } catch {
      // Fallback: the oriented edge endpoints.
      const [a, b] = edgeOrientedEnds(kernel, e);
      ep = [
        { x: a.x, y: a.y },
        { x: b.x, y: b.y },
      ];
    }
    raw.push(ep);
  }
  if (!raw.length) return [];
  const pts: Pt[] = [...raw[0]!];
  for (const ep0 of raw.slice(1)) {
    if (!ep0.length) continue;
    let ep = ep0;
    const dFirst = Math.hypot(ep[0]!.x - pts[pts.length - 1]!.x, ep[0]!.y - pts[pts.length - 1]!.y);
    const dLast = Math.hypot(
      ep[ep.length - 1]!.x - pts[pts.length - 1]!.x,
      ep[ep.length - 1]!.y - pts[pts.length - 1]!.y,
    );
    if (dLast < dFirst - 1e-9) ep = [...ep].reverse();
    pts.push(...ep);
  }
  // Orient the first edge by the closing check.
  const n0 = raw[0]!.length;
  if (n0 > 1 && pts.length > n0) {
    const first = pts.slice(0, n0);
    const dFirst = Math.hypot(first[0]!.x - pts[pts.length - 1]!.x, first[0]!.y - pts[pts.length - 1]!.y);
    const dLast = Math.hypot(
      first[first.length - 1]!.x - pts[pts.length - 1]!.x,
      first[first.length - 1]!.y - pts[pts.length - 1]!.y,
    );
    if (dLast < dFirst - 1e-9) {
      pts.splice(0, n0, ...[...first].reverse());
    }
  }
  return pts;
}

/** Floor outline polygon for a non-rectangular bottom
 * pocket (v428sidebnonrect, F2e): the floor face's outer
 * wire + island inner wires, sampled densely (72/edge so
 * a round recess is a 72-gon, area within 0.13% of the
 * disc) and simplified — collinear runs collapse to their
 * corners (an L floor is its 6 vertices), arcs keep
 * vertices within 0.02 mm of the sampled curve
 * (Douglas-Peucker). Outer CCW, inners CW. The census
 * records this only when the floor is not its footprint
 * rectangle; plan synthesis validates it against the
 * footprint + floor area before flying it. */
function bottomFloorOutline(kernel: Kernel, face: FaceRec): BottomOutline {
  const simplify = (raw: Pt[]): [number, number][] => {
    const pts: Pt[] = [];
    for (const p of raw) {
      const prev = pts[pts.length - 1];
      if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) > 1e-9) pts.push(p);
    }
    if (pts.length > 1) {
      const first = pts[0]!, last = pts[pts.length - 1]!;
      if (Math.hypot(first.x - last.x, first.y - last.y) <= 1e-9) pts.pop();
    }
    // Collinear collapse (line edges sampled at 72 points).
    let changed = true;
    while (changed && pts.length > 3) {
      changed = false;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[(i + pts.length - 1) % pts.length]!;
        const b = pts[i]!;
        const c = pts[(i + 1) % pts.length]!;
        const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
        const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
        if (Math.abs(cross) <= 1e-9 && dot > 0) {
          pts.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    // Douglas-Peucker on the closed chain (tol 0.02 mm).
    if (pts.length > 8) {
      const chain = [...pts, pts[0]!];
      const keep = new Array<boolean>(chain.length).fill(false);
      keep[0] = keep[chain.length - 1] = true;
      const stack: [number, number][] = [[0, chain.length - 1]];
      while (stack.length) {
        const [lo, hi] = stack.pop()!;
        const a = chain[lo]!, b = chain[hi]!;
        const dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        let worst = -1, worstD = 0.02;
        for (let i = lo + 1; i < hi; i++) {
          const p = chain[i]!;
          const d = len > 1e-12
            ? Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) / len
            : Math.hypot(p.x - a.x, p.y - a.y);
          if (d > worstD) { worstD = d; worst = i; }
        }
        if (worst >= 0) {
          keep[worst] = true;
          stack.push([lo, worst], [worst, hi]);
        }
      }
      const kept = chain.filter((_, i) => keep[i]);
      kept.pop(); // closing duplicate of the first vertex
      if (kept.length >= 3) pts.splice(0, pts.length, ...kept);
    }
    return pts.map((p) => [pyRound(p.x, 3), pyRound(p.y, 3)] as [number, number]);
  };
  const orient = (poly: [number, number][], ccw: boolean): [number, number][] => {
    let a = 0;
    for (let i = 0; i < poly.length; i++) {
      const [x1, y1] = poly[i]!;
      const [x2, y2] = poly[(i + 1) % poly.length]!;
      a += x1 * y2 - x2 * y1;
    }
    return (a > 0) === ccw ? poly : [...poly].reverse();
  };
  // Exact wire segments, chained in traversal order: line
  // endpoints are the true corners (dense wire sampling
  // chamfers a corner by one sample step), arcs sample at
  // <=5 degrees, a full circle is a 72-gon.
  const wirePoints = (wire: ShapeHandle): Pt[] => {
    const pts: Pt[] = [];
    let prevEnd: Pt | null = null;
    const segs = wireSegments(kernel, wire);
    for (let si = 0; si < segs.length; si++) {
      const seg = segs[si]!;
      const [s0, s1] = segEnds(seg);
      // First segment: orient by which end meets the next
      // segment (a reversed arc's stored a0 is its traversal
      // END — taking it as the start scrambles the chain
      // into chords across the floor, kookabus P02 recess).
      const reversed: boolean =
        prevEnd !== null
          ? Math.hypot(s1.x - prevEnd.x, s1.y - prevEnd.y) <
            Math.hypot(s0.x - prevEnd.x, s0.y - prevEnd.y) - 1e-9
          : si + 1 < segs.length &&
            (() => {
              const [n0, n1] = segEnds(segs[si + 1]!);
              const d = (p: Pt) =>
                Math.min(
                  Math.hypot(p.x - n0.x, p.y - n0.y),
                  Math.hypot(p.x - n1.x, p.y - n1.y),
                );
              return d(s0) < d(s1) - 1e-9;
            })();
      if (seg.kind === "line") {
        pts.push(reversed ? seg.p2 : seg.p1);
        prevEnd = reversed ? seg.p1 : seg.p2;
      } else if (seg.kind === "circle") {
        for (let i = 0; i < 72; i++) {
          const a = (i / 72) * Math.PI * 2;
          pts.push({ x: seg.c.x + seg.r * Math.cos(a), y: seg.c.y + seg.r * Math.sin(a) });
        }
        prevEnd = pts[0]!;
      } else if (seg.kind === "arc") {
        const spanDeg = ((seg.a1 - seg.a0) % 360 + 360) % 360 || 360;
        const n = Math.max(2, Math.ceil(spanDeg / 5));
        for (let i = 0; i < n; i++) {
          const deg = reversed
            ? seg.a1 - (spanDeg * i) / n
            : seg.a0 + (spanDeg * i) / n;
          const a = (deg * Math.PI) / 180;
          pts.push({ x: seg.c.x + seg.r * Math.cos(a), y: seg.c.y + seg.r * Math.sin(a) });
        }
        prevEnd = reversed ? s0 : s1;
      } else {
        const poly: Pt[] = reversed ? [...seg.pts].reverse() : seg.pts;
        pts.push(...poly.slice(0, -1));
        prevEnd = poly[poly.length - 1]!;
      }
    }
    return pts;
  };
  return {
    outer: orient(simplify(wirePoints(face.outer)), true),
    inners: face.inners.map((w) => orient(simplify(wirePoints(w)), false)),
  };
}

/** Outer wire of the XY silhouette = union of the outer wires
 * of all planar Z faces, fused as faces at Z=0 (V3 corpus-b2,
 * step_to_vcarve.py silhouette_outer_wire). Returns the largest
 * fused face's outer wire plus the areas of any other disjoint
 * fused faces — or null if the fuse fails (the caller falls
 * back to the largest single face).
 *
 * A single face (the old "largest outer wire") misses regions
 * that exist only at other Z levels: ColletWrench (B2) takes
 * its profile from the Z 6.00 handle face while the head lives
 * on the Z 18 top halves + the Z -12 bottom face — the emitted
 * profile came out 21.29 mm short and would sever the head.
 * The union covers the full wall footprint. Every face is part
 * of the solid so its projection lies inside the silhouette;
 * pocket floors and other interior wires are subsets and do
 * not move the outer boundary. Faces under 0.01 mm2 are
 * slivers, skipped. Only outer wires are fused (a holed face's
 * holes are interior — they do not move the outer boundary).
 * The biggest face is picked by INDEX, not handle identity:
 * getSubShapes returns fresh handles that never ===-match. */
function silhouetteOuterWire(
  kernel: Kernel,
  planarZ: { z: number; face: FaceRec }[],
): { wire: ShapeHandle; restAreas: number[] } | null {
  const faces: ShapeHandle[] = [];
  for (const { z, face } of planarZ) {
    try {
      // The ORIENTATION-AWARE outer wire (kernel.outerWire),
      // not the stored wire (face.outer): a reversed face's
      // stored wire traverses clockwise, so makeFace builds a
      // -Z face, and the fuse's same-domain unification will
      // not merge -Z faces with +Z faces — the union comes
      // back as its general-fuse cells (verified first-hand on
      // ColletWrench: 9 cells from stored wires, 2 unified
      // faces from outerWire). V3 reads f.outer_wire(), which
      // is orientation-aware the same way.
      const outer = kernel.outerWire(face.handle);
      const pts = wireSamplePoints(kernel, outer);
      if (Math.abs(polyArea(pts)) < 0.01) continue;
      const moved = kernel.translate(outer, 0, 0, -z);
      faces.push(kernel.makeFace(moved));
    } catch {
      continue;
    }
  }
  if (!faces.length) return null;
  try {
    const fused = kernel.fuseFaces(faces);
    const fl = kernel
      .getSubShapes(fused, "face")
      .map((fc) => ({ fc, area: kernel.getSurfaceArea(fc) }))
      .filter(({ area }) => area > 0.01);
    if (!fl.length) return null;
    let best = 0;
    for (let i = 1; i < fl.length; i++) if (fl[i]!.area > fl[best]!.area) best = i;
    const restAreas = fl.filter((_, i) => i !== best).map(({ area }) => area);
    return { wire: kernel.outerWire(fl[best]!.fc), restAreas };
  } catch {
    return null;
  }
}

/** True if material rises above the floor inside this inner
 * wire (a rib / boss island the pocket must preserve) —
 * tested by asking the solid whether points just above the
 * floor, inside the wire, are inside the solid. A hole or
 * deeper-pocket opening has void above the floor, so it tests
 * False. (step_to_vcarve.py _wire_is_island; the spike proved
 * containsPoint matches BRepClass3d_SolidClassifier exactly
 * on the island ground truth.) */
function wireIsIsland(kernel: Kernel, solid: ShapeHandle, poly: Pt[], floorZ: number): boolean {
  if (!poly.length || poly.length < 3) return false;
  const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
  const pts = poly.filter((_, i) => i % Math.max(1, Math.floor(poly.length / 6)) === 0).slice(0, 6);
  for (const pt of pts) {
    const px = pt.x;
    const py = pt.y;
    const dx = px - cx;
    const dy = py - cy;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-9) continue;
    for (const off of [0.3, 0.8, 2.0]) {
      if (off >= dist) continue;
      const tx = px - (dx / dist) * off;
      const ty = py - (dy / dist) * off;
      for (const dz of [0.1, 0.5]) {
        if (kernel.containsPoint(solid, { x: tx, y: ty, z: floorZ + dz }, 1e-6)) return true;
      }
    }
  }
  return false;
}

/** Arc-agreement tolerance for a single circle (V4.14
 * follow-up (f), the fillDisc double-tolerance corner): at 0.05
 * the classifier admits wires whose arcs disagree by the full
 * tolerance in centre AND radius at once, so the verifier's
 * disc can sit 0.05 from the generator's drill centre with the
 * radius 0.05 under the tool — and the fine-grid sim cuts stock
 * columns the pitch/2-expanded fillDisc leaves at the stock
 * top, past the 0.075 mm boundary band (4 reported survivors
 * on the worst config, 42 at R=9.525 on the diagonal). At 0.03
 * the worst fully-cut column sits at v-r <= 0.037 (diagonal
 * bound t(1+sqrt2) - 0.025*sqrt2), inside the 0.05 expansion,
 * and the full sweep shows 0 survivors and 0 raw mismatches;
 * 0.035 would clear the discrete sweep too but its diagonal
 * bound (0.0491) sits 0.0009 under the expansion — no margin.
 * Real wires measure 0.0000 spread on all 243 candidate wires
 * across the five acceptance jobs, so 0.03 rejects nothing
 * real. */
const SINGLE_CIRCLE_TOL_MM = 0.03;

/** A circle is often ONE edge — but OCC splits some circles
 * into two semicircular edges (a seam). Accept any set of
 * circle/arc edges that share one centre and radius and sweep
 * the full 360 degrees (step_to_vcarve.py
 * wire_is_single_circle). Exported for the tolerance test
 * (lib/pipeline/wire_is_single_circle.test.ts) — the tolerance
 * is the fillDisc corner's reachable band. */
export function wireIsSingleCircle(
  kernel: Kernel,
  wire: ShapeHandle,
): { cx: number; cy: number; r: number } | null {
  let centre: { x: number; y: number } | null = null;
  let radius: number | null = null;
  let sweep = 0;
  for (const e of wireEdgesOrdered(kernel, wire)) {
    for (const s of edgeSegments(kernel, e)) {
      let cx: number;
      let cy: number;
      let r: number;
      if (s.kind === "circle") {
        cx = s.c.x;
        cy = s.c.y;
        r = s.r;
        sweep += 360;
      } else if (s.kind === "arc") {
        cx = s.c.x;
        cy = s.c.y;
        r = s.r;
        sweep += pyMod(s.a1 - s.a0, 360);
      } else {
        return null;
      }
      if (centre === null) {
        centre = { x: cx, y: cy };
        radius = r;
      } else if (
        Math.abs(cx - centre.x) > SINGLE_CIRCLE_TOL_MM ||
        Math.abs(cy - centre.y) > SINGLE_CIRCLE_TOL_MM ||
        Math.abs(r - radius!) > SINGLE_CIRCLE_TOL_MM
      ) {
        return null;
      }
    }
  }
  if (centre === null || Math.abs(sweep - 360) > 1.0) return null;
  return { cx: centre.x, cy: centre.y, r: radius! };
}

/** Linear centre of mass of an edge (build123d's e.center(),
 * BRepGProp linear properties). Line: midpoint. Arc: the
 * circular-arc centroid — centre + R*sin(t/2)/(t/2) along the
 * span bisector (the geometric CCW span, traversal-
 * independent; a full circle's centroid is its centre).
 * Poly (spline/ellipse): the length-weighted centroid of the
 * 25-point discretisation. Used by the pocket-suppression
 * low-edge test, whose tolerances (0.05 mm Z, 0.1 mm
 * boundary) are tight — the bbox centre is not enough. */
function edgeCenterOfMass(kernel: Kernel, edge: ShapeHandle): Vec3 {
  const kind = kernel.curveType(edge);
  const { first, last } = kernel.curveParameters(edge);
  if (kind === "line") {
    const a = kernel.curvePointAtParam(edge, first);
    const b = kernel.curvePointAtParam(edge, last);
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
  }
  if (kind === "circle") {
    // Reuse the segment stream: its arc already carries the
    // true geometric span (global XY angles, CCW a0 -> a1),
    // so the centroid is the arc centroid of that span.
    const segs = edgeSegments(kernel, edge);
    const s = segs[0];
    if (!s) return { x: 0, y: 0, z: 0 };
    if (s.kind === "circle") {
      const data = kernel.curveData(edge);
      const cz = data.kind === "circle" ? data.center.z : 0;
      return { x: s.c.x, y: s.c.y, z: cz };
    }
    if (s.kind !== "arc") return { x: 0, y: 0, z: 0 };
    const data = kernel.curveData(edge);
    const cz = data.kind === "circle" ? data.center.z : 0;
    const sweepDeg = pyMod(s.a1 - s.a0, 360);
    const sweep = (sweepDeg * Math.PI) / 180;
    if (sweep < 1e-12) return { x: s.c.x, y: s.c.y, z: cz };
    const mid = ((s.a0 + sweepDeg / 2) * Math.PI) / 180;
    const k = Math.sin(sweep / 2) / (sweep / 2);
    return {
      x: s.c.x + s.r * k * Math.cos(mid),
      y: s.c.y + s.r * k * Math.sin(mid),
      z: cz,
    };
  }
  // Poly: length-weighted centroid of the discretisation.
  const pts: Vec3[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    pts.push(kernel.curvePointAtParam(edge, first + ((last - first) * i) / n));
  }
  let total = 0;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    total += len;
    sx += ((a.x + b.x) / 2) * len;
    sy += ((a.y + b.y) / 2) * len;
    sz += ((a.z + b.z) / 2) * len;
  }
  if (total < 1e-12) return pts[0] ?? { x: 0, y: 0, z: 0 };
  return { x: sx / total, y: sy / total, z: sz / total };
}

// ---------------------------------------------------------------------
// The classification core (main() phases, in order)
// ---------------------------------------------------------------------

/** A pocket floor (the Python `pockets` list entry). */
interface PocketRec {
  z: number;
  depth: number;
  face: FaceRec;
  segs: ClassSeg[];
  poly: Pt[];
  inner: ClassSeg[][];
  innerPolys: Pt[][];
  start: number;
  parent: PocketRec | null;
  cut: number;
  suppressed: boolean;
}

/** A hole (the Python `holes` list entry). */
interface HoleRec {
  cx: number;
  cy: number;
  dia: number;
  z0: number;
  z1: number;
  kind: "thru" | "blind_top" | "blind_bottom" | "internal";
}

/** One non-prismatic face's structured measurement (the
 * Python nonprism_info entry), for the post-processing plan. */
interface NonPrismInfo {
  kind: "fillet" | "chamfer" | "taper" | "freeform";
  face: FaceRec;
  angleDeg?: number;
  zSpan?: number;
  xySpan?: number;
  radius?: number;
  axis?: [number, number, number];
  majorRadius?: number;
  semiAngleDeg?: number;
  cx?: number;
  cy?: number;
  z0?: number;
  z1?: number;
  surfaceType?: string;
}

/** The post-processing default-call table (step_to_vcarve.py
 * _POST): (kind, location) -> (method, step, cnc_alternative). */
const POST_TABLE: Record<string, [string, string, string | null]> = {
  "fillet/outer_top": ["router_table", "Round over the top outer edge on the router table after the CNC cut.", "CNC: roundover bit in the spindle, or a ball-nose 3D finish pass."],
  "chamfer/outer_top": ["router_table", "Chamfer the top outer edge on the router table after the CNC cut.", "CNC: chamfer tool / V-bit."],
  "fillet/outer_bottom": ["router_table", "Round over the bottom outer edge on the router table (flip the part over) after the CNC cut.", "CNC: roundover bit in the spindle."],
  "chamfer/outer_bottom": ["router_table", "Chamfer the bottom outer edge on the router table (flip the part over) after the CNC cut.", "CNC: chamfer tool / V-bit."],
  "fillet/pocket_top": ["hand_router", "Round over the pocket's top edge with a handheld router (bearing-guided bit) — a router table cannot reach inside a pocket.", "CNC: roundover bit."],
  "chamfer/pocket_top": ["hand_router", "Chamfer the pocket's top edge with a handheld router (bearing-guided bit).", "CNC: chamfer tool."],
  "fillet/pocket_floor": ["cnc_3d", "Cut the pocket-floor fillet on the CNC with a ball-nose 3D finish pass — a router table cannot reach a floor fillet. Or leave the corner sharp.", null],
  "chamfer/pocket_floor": ["cnc_3d", "Cut the pocket-floor chamfer on the CNC (chamfer tool / ball-nose) — a router table cannot reach it.", null],
  "taper/pocket_top": ["cnc_3d", "Tapered pocket wall: cut with a 3D finishing pass on the CNC (ball-nose), or redesign the pocket as vertical + a post chamfer.", null],
  "taper/pocket_floor": ["cnc_3d", "Tapered pocket wall: cut with a 3D finishing pass on the CNC (ball-nose), or redesign the pocket as vertical + a post chamfer.", null],
  "taper/hole": ["drill_press", "Countersink the hole on the drill press after drilling.", "CNC: chamfer tool."],
  "taper/outer_top": ["cnc_3d", "Tapered outer wall: 3D finishing pass on the CNC (ball-nose), or redesign as vertical + post chamfer.", null],
  "taper/outer_bottom": ["cnc_3d", "Tapered outer wall: 3D finishing pass on the CNC (ball-nose), or redesign as vertical + post chamfer.", null],
  "fillet/outer_edge": ["router_table", "Round over the outer edge on the router table after the CNC cut.", "CNC: roundover bit in the spindle."],
  "chamfer/outer_edge": ["router_table", "Chamfer the outer edge on the router table after the CNC cut.", "CNC: chamfer tool / V-bit."],
  "chamfer/hole": ["drill_press", "Break / countersink the hole edge on the drill press after drilling.", "CNC: chamfer tool."],
  "freeform/other": ["cnc_3d", "Sculpted surface: 3D rough + finish from an STL in VCarve, or hand shaping.", null],
  "fillet/hole": ["hand", "Break the hole edge by hand (deburring tool / sanding) — small edge fillet.", null],
};

/** Tightest corner of a pocket outline (mm): the smallest arc
 * radius, or 0.0 if two straight edges meet at a sharp corner,
 * or null if the outline has no corners (round / spline
 * outline). (step_to_vcarve.py _pocket_corner_radius.) */

/** ClassSeg outline -> geometry Segs for the offsetter (V4.24
 * ringfit): lines carry over; an arc's traversal direction
 * comes from whether its centre is inside the loop (convex arc:
 * same sense as the loop; concave arc: opposite) — the stored
 * a0->a1 always runs CCW, so the direction is not in the
 * angles. The loop's winding is the SIGNED area: pocket floors
 * are CCW (+Z faces), but a profile from the silhouette
 * fuse-failure fallback can be CW (a bottom face's stored
 * wire), and polyArea's abs would decide its arcs as if CCW.
 * A CW-traversed arc also swaps a0/a1: geom Segs carry entry
 * at a0 (loops.ts segReverse), so emitting the stored angles
 * with ccw=false would trace the complementary arc — the same
 * swap expandPocketOutline applies on the way back. Returns
 * null for a circle/poly outline, which the offsetter cannot
 * carry as segments (the caller falls back — a circle's
 * collapse is its radius and its ring-0 length test already
 * decides it, so a null here is safe, never a skip). */
/** Geom segs for the first-segment record
 * (v426tabbedfirstseg): classSegsToGeomSegs, plus the
 * forms it refuses — a lone circle becomes its arc, a
 * poly (spline) expands to the chord chain the DXF
 * carries to the generator, so the measured contour is
 * the flown one. Null when the outline still cannot
 * convert (no record; the bound stands). */
function firstSegGeomSegs(segs: ClassSeg[], poly: Pt[]): Seg[] | null {
  const direct = classSegsToGeomSegs(segs, poly);
  if (direct !== null) return direct;
  if (!segs.length || !poly.length) return null;
  if (segs.length === 1 && segs[0]!.kind === "circle") {
    const c = segs[0]!;
    const ccw = polySignedArea(poly) > 0;
    return [{ kind: "arc", c: c.c, r: c.r, a0: 0, a1: 0, ccw }];
  }
  const loopCCW = polySignedArea(poly) > 0;
  const out: Seg[] = [];
  for (const s of segs) {
    if (s.kind === "line") {
      out.push({ kind: "line", p1: s.p1, p2: s.p2 });
    } else if (s.kind === "arc") {
      const ccw = pointInPolygon(s.c.x, s.c.y, poly) === loopCCW;
      const a0 = (s.a0 * Math.PI) / 180;
      const a1 = (s.a1 * Math.PI) / 180;
      out.push({ kind: "arc", c: s.c, r: s.r, a0: ccw ? a0 : a1, a1: ccw ? a1 : a0, ccw });
    } else if (s.kind === "poly") {
      const pts = s.pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        if (pts[i]!.x !== pts[i + 1]!.x || pts[i]!.y !== pts[i + 1]!.y) {
          out.push({ kind: "line", p1: pts[i]!, p2: pts[i + 1]! });
        }
      }
    } else {
      return null;
    }
  }
  return out.length ? out : null;
}

/** Filled-loop trim knots field (v426filledtrimknots): the
 * conditional-emission spread for loop_rings / child_outers.
 * No notches, a circle/poly outline the offsetter cannot
 * carry, or a linear filled contour at every filled set
 * emits nothing — those records stay byte-identical. */
function filledTrimField(
  segs: ClassSeg[],
  poly: Pt[],
  notches: PocketNotch[],
): { filled_trim_events?: ReturnType<typeof filledTrimEvents> & object } {
  if (notches.length === 0) return {};
  const geom = classSegsToGeomSegs(segs, poly);
  if (!geom) return {};
  const recs = filledTrimEvents(
    { layer: "", segs: geom, closed: true },
    notches,
    loopShrink(poly),
  );
  return recs ? { filled_trim_events: recs } : {};
}

function classSegsToGeomSegs(segs: ClassSeg[], poly: Pt[]): Seg[] | null {
  if (!segs.length || !poly.length) return null;
  if (segs.some((s) => s.kind === "circle" || s.kind === "poly")) return null;
  const loopCCW = polySignedArea(poly) > 0;
  const geomSegs: Seg[] = [];
  for (const s of segs) {
    if (s.kind === "line") {
      geomSegs.push({ kind: "line", p1: s.p1, p2: s.p2 });
    } else if (s.kind === "arc") {
      // Convex arc (centre inside the loop) runs with the loop;
      // concave arc (centre outside) runs against it.
      const ccw = pointInPolygon(s.c.x, s.c.y, poly) === loopCCW;
      const a0 = (s.a0 * Math.PI) / 180;
      const a1 = (s.a1 * Math.PI) / 180;
      geomSegs.push({
        kind: "arc",
        c: s.c,
        r: s.r,
        a0: ccw ? a0 : a1,
        a1: ccw ? a1 : a0,
        ccw,
      });
    } else {
      return null;
    }
  }
  return geomSegs;
}

/** The poly island contour vanish offset
 * (v426islandconcavepolyvanish, islandsteinerconcave §4.2):
 * contour_max_mm for an island carrying a poly (spline) seg,
 * or null when it carries none — line/arc/circle islands
 * price as today on this base (v426islandsteinerconcave
 * emits the same field for them; on stack rebase its
 * islandContourFields must keep this poly chord expansion
 * instead of reading 9999 for poly). classSegsToGeomSegs
 * refuses a poly outline, but the generator flies the island
 * contour as the DXF LWPOLYLINE chord loop
 * (segmentsToDxfEntities -> appendLwplSegs, chords with no
 * simplification) and skips it whole when offsetLoop(chords,
 * +d) is null — so expand each poly seg into its chords
 * (lines/arcs convert as classSegsToGeomSegs does) and
 * bisect loopOutwardMaxMm on that loop. The threshold is
 * densification-driven, not geometric: mixed U notch20
 * (25-pt spline notch) vanishes at 3.586, not notch/2 = 10,
 * because short chords break the offsetter's joins; a
 * convex spline blob never vanishes (9999). Ceil 3 dp /
 * 9999 never-vanishes, the collapse_mm convention.
 * Band cost cap decision (v426polybandcost, polyisland-
 * bands §4.2): when the sibling's contour_bands_mm scan
 * lands with its <=256-seg cap, keep the cap — censused
 * on fbc6db86, no >256-seg chord loop forms at any
 * standard offset above this max (coarse-feature mixed
 * forms max past the largest standard offset after lobe
 * recovery; densified forms collapse monotone toward 0;
 * poly_band_cost.test.ts pins). A full scan past the cap
 * is minutes per island at 0.5-1.5s/probe, and geometric
 * decimation does not transfer (banding is a join-
 * breakage artifact of the flown densification). Revisit
 * only on a censused >256 standard-offset band, via
 * bounded point-probes of the standard offsets on the
 * flown loop. Base-relative: re-measure on stack rebase.
 * Degenerate/hostile geometry (non-finite points, fewer
 * than 3 distinct chord vertices, zero area, a circle seg
 * mixed in) reads 9999 — never skip on no proof. */
/** The flown chord loop of a poly island outline (poly segs
 * expanded to chords, lines/arcs as classSegsToGeomSegs
 * converts them), or null for degenerate/hostile geometry —
 * the caller reads 9999 / no bands, never a skip on no
 * proof. Shared by islandContourMaxMm and the band scan
 * (v426polyislandbands) so both measure the same loop. */
function polyIslandChordSegs(segs: ClassSeg[], poly: Pt[]): Seg[] | null {
  if (!segs.some((s) => s.kind === "poly")) return null;
  if (!poly.length || poly.some((pt) => !Number.isFinite(pt.x) || !Number.isFinite(pt.y))) {
    return null;
  }
  const loopCCW = polySignedArea(poly) > 0;
  if (Math.abs(polySignedArea(poly)) <= 1e-12) return null;
  const geomSegs: Seg[] = [];
  const verts = new Set<string>();
  const pushLine = (p1: Pt, p2: Pt) => {
    if (!Number.isFinite(p1.x) || !Number.isFinite(p1.y) ||
        !Number.isFinite(p2.x) || !Number.isFinite(p2.y)) return false;
    if (Math.hypot(p2.x - p1.x, p2.y - p1.y) <= 1e-12) return true;
    geomSegs.push({ kind: "line", p1, p2 });
    verts.add(`${p1.x},${p1.y}`);
    verts.add(`${p2.x},${p2.y}`);
    return true;
  };
  for (const s of segs) {
    if (s.kind === "poly") {
      for (let i = 0; i + 1 < s.pts.length; i++) {
        if (!pushLine(s.pts[i]!, s.pts[i + 1]!)) return null;
      }
    } else if (s.kind === "line") {
      if (!pushLine(s.p1, s.p2)) return null;
    } else if (s.kind === "arc") {
      const ccw = pointInPolygon(s.c.x, s.c.y, poly) === loopCCW;
      const a0 = (s.a0 * Math.PI) / 180;
      const a1 = (s.a1 * Math.PI) / 180;
      geomSegs.push({
        kind: "arc", c: s.c, r: s.r,
        a0: ccw ? a0 : a1, a1: ccw ? a1 : a0, ccw,
      });
    } else {
      return null;
    }
  }
  if (geomSegs.length < 3 || verts.size < 3) return null;
  return geomSegs;
}

/* Band tail decision (v426polybandtail):
 * Band tail decision (v426polybandtail, base fbc6db86):
 * form bands above this max (polyislandbands §4.1 — w2 band
 * [1.40,1.50] above max 1.400, emitted lo edge 1.473, charge
 * at 1.40-1.47 skipped) no longer exist on this tree: the
 * offsetter trim recovery (v426trimoffsetd4) forms the
 * contour through the old band region, raising the max past
 * it (w2 17.103, w14 36.001), and a 37-shape census found
 * no form above the max at coarse scan step
 * max(0.05, range/256). No finer tail scan / band record is
 * emitted here — it would find nothing; poly_band_tail
 * .test.ts pins the closed gap so an offsetter change that
 * reopens a band above the max fails there first. On stack,
 * v426polyislandbands' contour_bands_mm scan likewise emits
 * nothing on this base (its 1.400/15.018 pins re-pin there). */
export function islandContourMaxMm(segs: ClassSeg[], poly: Pt[]): number | null {
  if (!segs.some((s) => s.kind === "poly")) return null;
  const geomSegs = polyIslandChordSegs(segs, poly);
  if (!geomSegs) return 9999;
  const loop = { layer: "", segs: geomSegs, closed: true };
  // Single-form max: the generator island contour is
  // offsetLoop (toolpaths island_too_small), never lobes —
  // lobe-forming past the null does not fly (U-notch probe:
  // offsetLoop null past 10.001 at every d, offsetLoopAll
  // forms; suite-debt chunk11). Bands carry form-after-null.
  const max = loopOutwardMaxMm(loop, poly);
  return Number.isFinite(max) ? Math.ceil(max * 1000) / 1000 : 9999;
}

/** Trim-event knots for one outline (v426trimregime-
 * piecewise): conditional emission — the field rides the
 * loop_rings / child_outers record only when the flown
 * contour P(d) deviates from linear/Steiner at a priced
 * offset (loopTrimEvents), so trim-free records and parity
 * manifests stay byte-identical. A circle/poly outline the
 * offsetter cannot carry emits nothing (a circle's P(d) is
 * Steiner-exact; a spline outline keeps today's price). */
function trimEventsField(
  segs: ClassSeg[],
  poly: Pt[],
): { trim_events: [number, number, number][] } | Record<string, never> {
  const geom = classSegsToGeomSegs(segs, poly);
  if (!geom) return {};
  const events = loopTrimEvents(
    { layer: "", segs: geom, closed: true },
    // Exact perimeter + shrink baselines (V4.26
    // descriptor3dp + descriptorbbox3dp): the knots are
    // absolute contours priced against the exact ring
    // perim and the exact shrink record.
    segsPerimeter(segs),
    loopShrink(poly),
  );
  return events === null ? {} : { trim_events: events };
}

/** The kinked filled-arc fields for one outline
 * (v426filledkinkedarc): filledKinkContour's record on the
 * all-candidate spliced outline, plus the spliced outline's
 * collapse as the dmax bound (loopCollapseMm bisection on
 * offsetLoop, floored to 3 dp — the correction applies only
 * below it, where the filled ring forms; 9999 when the
 * offset never vanishes). Empty spread when no kinked arc
 * junction exists on the spliced outline (tangent-only /
 * notch-less records stay byte-identical). */
function filledKinkFields(
  segs: ClassSeg[],
  poly: Pt[],
): {
  filled_kink_base_delta?: number;
  filled_kink_arcs?: [number, number, number, number, number, number][];
  filled_kink_dmax_mm?: number;
} {
  const rec = filledKinkContour(segs, poly);
  if (rec === null) return {};
  const geom = classSegsToGeomSegs(rec.spliced, poly);
  const collapse = geom
    ? loopCollapseMm({ layer: "", segs: geom, closed: true }, poly)
    : NaN;
  if (!(collapse > 0)) return {};
  return {
    filled_kink_base_delta: pyRound(rec.baseDelta, 3),
    filled_kink_arcs: rec.arcs.map(
      ([theta, r, dIn, dOut, lenIn, lenOut]) =>
        [
          pyRound(theta, 6),
          pyRound(r, 3),
          pyRound(dIn, 6),
          pyRound(dOut, 6),
          pyRound(lenIn, 3),
          pyRound(lenOut, 3),
        ] as [number, number, number, number, number, number],
    ),
    filled_kink_dmax_mm: Number.isFinite(collapse)
      ? Math.floor(collapse * 1000) / 1000
      : 9999,
  };
}

/** Forming intervals above a poly island's contour max
 * (v426polyislandbands, pinchbandrecord §4.2): the chord
 * path returned the bisection first-null only, but
 * offsetLoop null-ness on the chord loop is non-monotone
 * for coarse/mixed poly outlines (line V-notch + spline
 * edge elsewhere: w2 max 1.400, band [1.40,1.50] contains
 * the standard offset 1.5; w14 max 15.018, bands to
 * ~21.0) — the estimator skipped a contour the generator
 * flies at a band offset. Densified spline forms (25-pt
 * production edges, clustered params, scaled outlines)
 * census monotone above the max, so monotone poly islands
 * emit nothing and stay byte-identical. Bounded cost: the
 * scan (<=256+128 probes + edge bisections) runs only on
 * chord loops of <=256 segs (~10 spline edges); finer
 * densification collapses the max toward 0 and censused
 * monotone, and per-probe cost grows with seg count
 * (n1068 chord loop: ~1.5 s/probe), so past the cap no
 * bands are emitted (residual, single value stands).
 * Degenerate/hostile geometry: no bands, never invented. */
export function islandContourBandsMm(
  segs: ClassSeg[],
  poly: Pt[],
): [number, number][] {
  if (!segs.some((s) => s.kind === "poly")) return [];
  const geomSegs = polyIslandChordSegs(segs, poly);
  if (!geomSegs || geomSegs.length > 256) return [];
  return loopFormBandsMm({ layer: "", segs: geomSegs, closed: true }, poly, 1, true);
}

/** Poly pocket collapse + forming bands (v426polypocketbands,
 * polyislandbands §4.5): collapse_mm for a pocket/child
 * outline carrying a poly seg, or null when it carries none
 * (the geom path prices as today; pinchbandrecord emits
 * collapse_bands_mm there on stack — complementary branches,
 * one field). classSegsToGeomSegs refuses poly, so these
 * records read 9999 and the estimator charged rings the
 * generator never flies (60x40 spline-top pocket: chord
 * collapse 2.566, pocketRings 0 rings at EM6.35, finish
 * phantom 12.608 s). The generator offsets the DXF chord
 * loop after fillNarrowSlots' collinear merge, so expand
 * chords and merge collinear segments identically (exact
 * cross <= 1e-9, same direction, 8 passes): a spike tip
 * drawn as collinear poly chords then reads the geom spike
 * collapse 3.316, not the raw-chord 1.005 that would skip
 * flown rings. collapse_mm is loopCollapseMm (pinch guard
 * included) ceil 3 dp / 9999 never-collapses, the geom
 * convention. collapse_bands_mm is loopFormBandsMm dir=-1
 * above the first proven null, emitted only when detected
 * (coarse V-notch pocket band [3.51,4.68] covers wall
 * 3.675; densified spline forms census monotone, no field).
 * Cost cap: merged chord loops over 256 segs read 9999 with
 * no bands (byte-identical to today; the guard + band scans
 * are ~384 offset probes and per-probe cost grows with seg
 * count — residual). Degenerate/hostile reads 9999. */
export function polyPocketCollapseFields(
  segs: ClassSeg[],
  poly: Pt[],
): { collapse_mm: number; collapse_bands_mm?: [number, number][] } | null {
  if (!segs.some((s) => s.kind === "poly")) return null;
  const chordSegs = polyIslandChordSegs(segs, poly);
  if (!chordSegs) return { collapse_mm: 9999 };
  let merged = [...chordSegs];
  for (let pass = 0; pass < 8; pass++) {
    let didMerge = false;
    for (let i = 0; i < merged.length; i++) {
      const a = merged[i]!;
      const b = merged[(i + 1) % merged.length]!;
      if (a.kind !== "line" || b.kind !== "line") continue;
      const v1 = { x: a.p2.x - a.p1.x, y: a.p2.y - a.p1.y };
      const v2 = { x: b.p2.x - b.p1.x, y: b.p2.y - b.p1.y };
      const cross = v1.x * v2.y - v1.y * v2.x;
      const dot = v1.x * v2.x + v1.y * v2.y;
      if (Math.abs(cross) > 1e-9 || dot <= 0) continue;
      merged.splice(i, 2, { kind: "line", p1: a.p1, p2: b.p2 });
      didMerge = true;
      break;
    }
    if (!didMerge) break;
  }
  if (merged.length > 256) return { collapse_mm: 9999 };
  const loop = { layer: "", segs: merged, closed: true };
  const c = loopCollapseMm(loop, poly);
  const collapse_mm = Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
  if (collapse_mm >= 9999) return { collapse_mm };
  const bands = loopFormBandsMm(loop, poly, -1, true);
  return bands.length > 0
    ? { collapse_mm, collapse_bands_mm: bands }
    : { collapse_mm };
}

/** Offset a pocket floor outline to its WALL outline (V4.17,
 * island-base v427bullnoseislandbase): the outer wall outline is
 * the floor outline offset outward by the floor-fillet radius,
 * and an island's wall outline is its floor outline offset
 * INWARD by the island-base fillet radius — the generator cuts
 * the wall at the outline, so the layer must carry the wall,
 * not the floor (a floor outline leaves a ledge around the
 * pocket / island above the fillet, which sim-verify flags as
 * uncut; expanding a sharp boundary by another boundary's
 * radius gouges it). d is signed (positive expands the enclosed
 * area, negative shrinks it) and may be per-segment, so
 * non-uniform fillet radii move each segment by its own radius
 * (a sharp segment moves 0); a uniform array collapses to the
 * scalar form, byte-identical to the V4.17 expansion. Mitered
 * joins: the wall planes meet sharply at the plan corners; the
 * offsetter's round join would round them by d. Returns null
 * when the outline carries a seg kind the offsetter cannot
 * carry (a densified spline "poly") — the caller keeps the
 * floor outline and flags it, never silently. A single-circle
 * outline offsets by radius (no offsetter needed); an arc's
 * traversal direction comes from whether its centre is inside
 * the loop (convex arc: same sense as the loop; concave arc:
 * opposite) — the stored a0→a1 always runs CCW, so the
 * direction is not in the angles. */
function expandPocketOutline(
  segs: ClassSeg[],
  poly: Pt[],
  dIn: number | number[],
): { segs: ClassSeg[]; poly: Pt[] } | null {
  if (!segs.length || !poly.length) return null;
  if (Array.isArray(dIn) && dIn.length !== segs.length) return null;
  const d: number | number[] =
    Array.isArray(dIn) && dIn.every((v) => v === dIn[0]) ? dIn[0]! : dIn;
  if (typeof d === "number" && !(d !== 0 && Number.isFinite(d))) return null;
  if (Array.isArray(d) && d.some((v) => !Number.isFinite(v))) return null;
  if (segs.some((s) => s.kind === "poly")) return null;
  if (segs.length === 1 && segs[0]!.kind === "circle") {
    const c = segs[0]!;
    const dd = typeof d === "number" ? d : d[0]!;
    if (!(c.r + dd > 0)) return null;
    const expanded: ClassSeg[] = [{ kind: "circle", c: c.c, r: c.r + dd }];
    const expandedPoly = poly.map((pt) => {
      const dx = pt.x - c.c.x;
      const dy = pt.y - c.c.y;
      const len = Math.hypot(dx, dy) || 1;
      return { x: c.c.x + (dx / len) * (c.r + dd), y: c.c.y + (dy / len) * (c.r + dd) };
    });
    return { segs: expanded, poly: expandedPoly };
  }
  const geomSegs = classSegsToGeomSegs(segs, poly);
  if (!geomSegs) return null;
  const off = offsetLoop({ layer: "", segs: geomSegs, closed: true }, d, { join: "miter" });
  if (!off) return null;
  const outSegs: ClassSeg[] = off.map((s) => {
    if (s.kind === "line") return { kind: "line", p1: s.p1, p2: s.p2 };
    const a0 = (s.a0 * 180) / Math.PI;
    const a1 = (s.a1 * 180) / Math.PI;
    // ClassSeg arcs store a0→a1 CCW; the chain order carries
    // the traversal direction, so swap a CW arc's angles back.
    return s.ccw
      ? { kind: "arc", c: s.c, r: s.r, a0, a1 }
      : { kind: "arc", c: s.c, r: s.r, a0: a1, a1: a0 };
  });
  return { segs: outSegs, poly: loopPoints({ segs: off }) };
}

function pocketCornerRadius(segs: ClassSeg[]): number | null {
  if (!segs.length) return null;
  const radii: number[] = [];
  let sharp = false;
  for (const s of segs) {
    if (s.kind === "arc" || s.kind === "circle") radii.push(s.r);
  }
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const a = segs[i]!;
    const b = segs[(i + 1) % n]!;
    if (a.kind !== "line" || b.kind !== "line") continue;
    const d1: [number, number] = [a.p2.x - a.p1.x, a.p2.y - a.p1.y];
    const d2: [number, number] = [b.p2.x - b.p1.x, b.p2.y - b.p1.y];
    const n1 = Math.hypot(d1[0], d1[1]);
    const n2 = Math.hypot(d2[0], d2[1]);
    if (n1 < 1e-9 || n2 < 1e-9) continue;
    const cosang = (d1[0] * d2[0] + d1[1] * d2[1]) / (n1 * n2);
    if (cosang < Math.cos((10 * Math.PI) / 180)) {
      sharp = true;
      break;
    }
  }
  if (sharp) return 0.0;
  if (radii.length) return pyRound(Math.min(...radii), 3);
  return null;
}

/** Bay outer record (v426bayclipmirror, clipringgapchord
 * §4.3): [side, centreOffset_mm, radius_mm] when the pocket
 * outline is exactly a rectangle with one semicircular bay
 * bulging OUT of one edge — five axis-aligned lines covering
 * the rect perimeter less the bay mouth, one 180-degree arc
 * whose diameter is the mouth, mouth lands > 0 on both
 * sides. side 0=N, 1=E, 2=S, 3=W; centreOffset from the
 * bbox min along the bay edge's axis (translation-invariant,
 * layout does not move it). Anything else — a notch arc
 * bulging in, a second arc, a split edge that double-covers
 * — returns null and no record is emitted: the estimator's
 * bay ring construction is exact only for this form. */
export function pocketBayOuter(
  segs: ClassSeg[],
): [number, number, number] | null {
  if (segs.length !== 6) return null;
  const arcs = segs.filter((s) => s.kind === "arc");
  const lines = segs.filter((s) => s.kind === "line");
  if (arcs.length !== 1 || lines.length !== 5) return null;
  const arc = arcs[0]!;
  if (arc.kind !== "arc") return null;
  const r = arc.r;
  if (!Number.isFinite(r) || r <= 0) return null;
  const sweep = pyMod(arc.a1 - arc.a0, 360);
  if (Math.abs(sweep - 180) > 0.5) return null;
  const tol = 0.01;
  // Rect from the line endpoints; every line axis-aligned on
  // the rect boundary.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of lines) {
    if (s.kind !== "line") return null;
    for (const p of [s.p1, s.p2]) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    }
  }
  if (!(x1 > x0) || !(y1 > y0)) return null;
  // Per-edge coverage intervals from the lines: each rect
  // edge fully covered except the bay mouth on its edge.
  const cover: [number, number][][] = [[], [], [], []]; // N E S W, along-axis
  for (const s of lines) {
    if (s.kind !== "line") return null;
    const { p1, p2 } = s;
    if (Math.abs(p1.y - p2.y) <= tol && Math.abs(p1.x - p2.x) > tol) {
      const iv: [number, number] = [Math.min(p1.x, p2.x), Math.max(p1.x, p2.x)];
      if (Math.abs(p1.y - y1) <= tol) cover[0]!.push(iv);
      else if (Math.abs(p1.y - y0) <= tol) cover[2]!.push(iv);
      else return null;
    } else if (Math.abs(p1.x - p2.x) <= tol && Math.abs(p1.y - p2.y) > tol) {
      const iv: [number, number] = [Math.min(p1.y, p2.y), Math.max(p1.y, p2.y)];
      if (Math.abs(p1.x - x1) <= tol) cover[1]!.push(iv);
      else if (Math.abs(p1.x - x0) <= tol) cover[3]!.push(iv);
      else return null;
    } else return null;
  }
  const covered = (ivs: [number, number][], lo: number, hi: number): boolean => {
    const sorted = [...ivs].sort((a, b) => a[0] - b[0]);
    let cur = lo;
    for (const [a, b] of sorted) {
      if (a >= hi - tol) break;
      if (a > cur + tol) return false;
      cur = Math.max(cur, Math.min(b, hi));
    }
    return cur >= hi - tol;
  };
  // Bay side from the arc centre on a rect edge + bulge out.
  const midAng = ((arc.a0 + 90) * Math.PI) / 180;
  const mid = { x: arc.c.x + r * Math.cos(midAng), y: arc.c.y + r * Math.sin(midAng) };
  let side = -1;
  if (Math.abs(arc.c.y - y1) <= tol && mid.y > y1 + r / 2) side = 0;
  else if (Math.abs(arc.c.x - x1) <= tol && mid.x > x1 + r / 2) side = 1;
  else if (Math.abs(arc.c.y - y0) <= tol && mid.y < y0 - r / 2) side = 2;
  else if (Math.abs(arc.c.x - x0) <= tol && mid.x < x0 - r / 2) side = 3;
  if (side < 0) return null;
  const horiz = side === 0 || side === 2;
  const edgeLo = horiz ? x0 : y0;
  const edgeHi = horiz ? x1 : y1;
  const centre = horiz ? arc.c.x : arc.c.y;
  // Mouth lands > 0 on both sides.
  if (centre - r <= edgeLo + tol || centre + r >= edgeHi - tol) return null;
  for (let e = 0; e < 4; e++) {
    const lo = e === 0 || e === 2 ? x0 : y0;
    const hi = e === 0 || e === 2 ? x1 : y1;
    if (e !== side) {
      if (!covered(cover[e]!, lo, hi)) return null;
    } else if (
      !covered(cover[e]!, lo, centre - r) ||
      !covered(cover[e]!, centre + r, hi)
    ) {
      return null;
    }
  }
  return [side, pyRound(centre - edgeLo, 3), pyRound(r, 3)];
}

/** Interior angle (degrees) of each counted corner of a pocket
 * outline — one entry per corner counted by the corner count
 * (arcs + sharp line-line vertices), in wire order.
 * (step_to_vcarve.py _pocket_corner_angles, finding-6 (c);
 * V4.24 slice 1.) A sharp line-line vertex gets its exact
 * interior angle from the turn between the two direction
 * vectors and the loop's orientation (signed area): theta =
 * pi - phi for a CCW loop, pi + phi for a CW loop, where phi
 * is the signed turn. An arc segment (a filleted corner) gets
 * 90.0 — the scorer behaviour for filleted corners is
 * preserved (the design radius already accounts for the fillet;
 * the angle correction matters for sharp corners). A lone
 * circle has no corners ([]) and an empty outline has none.
 * Angles are rounded to 3 decimals, like the other est
 * measurements. The estimator reads these as the ring-feed
 * factor input (ringFeedFactor takes angles[-1], the first
 * vertex's interior angle, when the all-lines check passes). */
export function pocketCornerAngles(segs: ClassSeg[]): number[] {
  if (!segs.length) return [];
  if (segs.length === 1 && segs[0]!.kind === "circle") return [];
  // Loop orientation from the signed area of the wire vertices
  // (arc endpoints stand in for arcs — only the sign matters).
  const pts = segs.map((s) => segEnds(s)[0]!);
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i]!;
    const p1 = pts[(i + 1) % pts.length]!;
    area2 += p0.x * p1.y - p1.x * p0.y;
  }
  const ccw = area2 > 1e-12;
  const angles: number[] = [];
  const n = segs.length;
  for (let i = 0; i < n; i++) {
    const s = segs[i]!;
    if (s.kind === "arc") {
      angles.push(90.0);
      continue;
    }
    const a = segs[i]!;
    const b = segs[(i + 1) % n]!;
    if (a.kind !== "line" || b.kind !== "line") continue;
    const d1: [number, number] = [a.p2.x - a.p1.x, a.p2.y - a.p1.y];
    const d2: [number, number] = [b.p2.x - b.p1.x, b.p2.y - b.p1.y];
    const n1 = Math.hypot(d1[0], d1[1]);
    const n2 = Math.hypot(d2[0], d2[1]);
    if (n1 < 1e-9 || n2 < 1e-9) continue;
    const cosang = (d1[0] * d2[0] + d1[1] * d2[1]) / (n1 * n2);
    if (cosang < Math.cos((10 * Math.PI) / 180)) {
      if (Math.abs(area2) < 1e-12) {
        angles.push(90.0);
        continue;
      }
      const u: [number, number] = [d1[0] / n1, d1[1] / n1];
      const w: [number, number] = [d2[0] / n2, d2[1] / n2];
      const phi = Math.atan2(u[0] * w[1] - u[1] * w[0], u[0] * w[0] + u[1] * w[1]);
      const theta = ccw ? Math.PI - phi : Math.PI + phi;
      let deg = ((theta * 180) / Math.PI) % 360;
      if (deg <= 0) deg = 360 + deg;
      angles.push(pyRound(deg, 3));
    }
  }
  return angles;
}

/** Collinear-split square width (= side) (v426sqdiscsplit,
 * sqdiscwindow §4.3): a true square carrying exactly one
 * collinear split vertex on an edge (5 vertices, lines/poly
 * only — the 4-vertex square is sqdiscwindow's class,
 * non-square rectangle rectexactwindow's, regular pentagon
 * pentdiscwindow's). Removing the split vertex leaves a
 * square: concyclic equal chords in angular order. Returns
 * side 2*R*cos(pi/4) at 6 dp, only width <= 25.4 (wider
 * needs EM > 25.399, past the standard catalogue);
 * hostile/irregular/multi-split geometry null. In the
 * degenerate window (2*wallOff, 2*wallOff+0.00099] the
 * generator flies nothing at any split position/rotation
 * (census t=0.25/0.5/0.9, rot 0/0.3/1.0) while producer
 * collapse reads wallOff+0.026 / hand ~= apothem. */
export function sqdiscsplitWidthMm(segs: ClassSeg[]): number | null {
  const raw: Pt[] = [];
  for (const s of segs) {
    if (s.kind === "line") raw.push(s.p1);
    else if (s.kind === "poly") raw.push(...s.pts);
    else return null;
  }
  if (raw.length > 1) {
    const a = raw[0]!, b = raw[raw.length - 1]!;
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) raw.pop();
  }
  if (raw.length !== 5) return null;
  if (!raw.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))) return null;
  // Exactly one vertex strictly between its neighbours on
  // their line (the split); removing it leaves the square.
  const splits: number[] = [];
  for (let i = 0; i < 5; i++) {
    const a = raw[(i + 4) % 5]!, q = raw[i]!, b = raw[(i + 1) % 5]!;
    const abx = b.x - a.x, aby = b.y - a.y;
    const ab = Math.hypot(abx, aby);
    if (!(ab > 0)) return null;
    const dist = Math.abs((q.x - a.x) * aby - (q.y - a.y) * abx) / ab;
    const along = ((q.x - a.x) * abx + (q.y - a.y) * aby) / ab;
    if (dist <= Math.max(1e-6, ab * 1e-6) && along > 1e-9 && along < ab - 1e-9) {
      splits.push(i);
    }
  }
  if (splits.length !== 1) return null;
  const pts = raw.filter((_, i) => i !== splits[0]);
  const cx = pts.reduce((t, q) => t + q.x, 0) / 4;
  const cy = pts.reduce((t, q) => t + q.y, 0) / 4;
  const radii = pts.map((q) => Math.hypot(q.x - cx, q.y - cy));
  const r = radii[0]!;
  if (!(r > 0)) return null;
  const tol = Math.max(1e-6, r * 1e-6);
  if (!radii.every((x) => Math.abs(x - r) <= tol)) return null;
  const chord = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
  if (!(chord > 0)) return null;
  let turnSign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!, b = pts[(i + 1) % 4]!;
    if (Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - chord) > tol) return null;
    const cross =
      (a.x - cx) * (b.y - cy) - (a.y - cy) * (b.x - cx);
    const dot = (a.x - cx) * (b.x - cx) + (a.y - cy) * (b.y - cy);
    const step = Math.atan2(cross, dot);
    if (Math.abs(Math.abs(step) - (2 * Math.PI) / 4) > 1e-4) return null;
    if (turnSign === 0) turnSign = Math.sign(step);
    else if (Math.sign(step) !== turnSign) return null;
  }
  const width = 2 * r * Math.cos(Math.PI / 4);
  if (!(width > 0) || width > 25.4) return null;
  return pyRound(width, 6);
}

/** Multi-split square width (= side) (v426sqdiscmultisplit,
 * sqdiscsplit §4.3): a true square carrying >=2 collinear
 * split vertices on its edges (6+ vertices, lines/poly
 * only — the 4-vertex square is sqdiscwindow's class, the
 * 5-vertex exactly-one-split square sqdiscsplit's,
 * non-square rectangle rectexactwindow's, regular pentagon
 * pentdiscwindow's). Removing every split vertex leaves a
 * square: concyclic equal chords in angular order. Returns
 * side 2*R*cos(pi/4) at 6 dp, only width <= 25.4 (wider
 * needs EM > 25.399, past the standard catalogue);
 * hostile/irregular geometry null. In the degenerate
 * window (2*wallOff, 2*wallOff+0.00099] the generator
 * flies nothing at any split count/position/rotation
 * (census 6-20 pts, rot 0/0.3/1.0) while midpoint-split /
 * poly-merged producer collapse reads wallOff+0.026 and
 * hand collapse ~= apothem (off-midpoint geom producer
 * collapse reads the min segment <= wallOff, already
 * vanishing). */
export function sqdiscmultisplitWidthMm(segs: ClassSeg[]): number | null {
  const raw: Pt[] = [];
  for (const s of segs) {
    if (s.kind === "line") raw.push(s.p1);
    else if (s.kind === "poly") raw.push(...s.pts);
    else return null;
  }
  if (raw.length > 1) {
    const a = raw[0]!, b = raw[raw.length - 1]!;
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) raw.pop();
  }
  if (raw.length < 6) return null;
  if (!raw.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))) return null;
  // Every split vertex strictly between its neighbours on
  // their line; removing all of them leaves the square.
  // Duplicate split/corner vertices are not strictly
  // between, so they survive removal and fail the 4-corner
  // check below.
  const n = raw.length;
  const splits = new Set<number>();
  for (let i = 0; i < n; i++) {
    const a = raw[(i + n - 1) % n]!, q = raw[i]!, b = raw[(i + 1) % n]!;
    const abx = b.x - a.x, aby = b.y - a.y;
    const ab = Math.hypot(abx, aby);
    if (!(ab > 0)) return null;
    const dist = Math.abs((q.x - a.x) * aby - (q.y - a.y) * abx) / ab;
    const along = ((q.x - a.x) * abx + (q.y - a.y) * aby) / ab;
    if (dist <= Math.max(1e-6, ab * 1e-6) && along > 1e-9 && along < ab - 1e-9) {
      splits.add(i);
    }
  }
  if (splits.size < 2) return null;
  const pts = raw.filter((_, i) => !splits.has(i));
  if (pts.length !== 4) return null;
  const cx = pts.reduce((t, q) => t + q.x, 0) / 4;
  const cy = pts.reduce((t, q) => t + q.y, 0) / 4;
  const radii = pts.map((q) => Math.hypot(q.x - cx, q.y - cy));
  const r = radii[0]!;
  if (!(r > 0)) return null;
  const tol = Math.max(1e-6, r * 1e-6);
  if (!radii.every((x) => Math.abs(x - r) <= tol)) return null;
  const chord = Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y);
  if (!(chord > 0)) return null;
  let turnSign = 0;
  for (let i = 0; i < 4; i++) {
    const a = pts[i]!, b = pts[(i + 1) % 4]!;
    if (Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - chord) > tol) return null;
    const cross =
      (a.x - cx) * (b.y - cy) - (a.y - cy) * (b.x - cx);
    const dot = (a.x - cx) * (b.x - cx) + (a.y - cy) * (b.y - cy);
    const step = Math.atan2(cross, dot);
    if (Math.abs(Math.abs(step) - (2 * Math.PI) / 4) > 1e-4) return null;
    if (turnSign === 0) turnSign = Math.sign(step);
    else if (Math.sign(step) !== turnSign) return null;
  }
  const width = 2 * r * Math.cos(Math.PI / 4);
  if (!(width > 0) || width > 25.4) return null;
  return pyRound(width, 6);
}

/** Start point [x, y] (mm) of a loop's entry point — the point
 * the generator rapids to for the contour's entry
 * (step_to_vcarve.py _loop_start_mm, finding-6 rapid
 * residual; V4.24 slice 8). The first NON-poly segment's start,
 * falling back to the first segment's start when the wire is
 * all poly — a wire that opens with spline discretisations
 * starts at its first straight segment, not at its first point.
 * A circle's start is its east point (segEnds). null when the
 * wire has no segments. Exact by default (V4.26
 * facinganchor3dp made the facing anchor exact — at 3 dp
 * the anchor-only raster line count flips on general
 * coordinates, exit parity 56.007 mm on the census
 * exemplar; V4.26 profilepocketislandanchor3dp extends
 * exact to pocket/profile/island anchors — at 3 dp the
 * filled corner gate flips at a true 0.0104 mm from the
 * corner (+3.352 s, entry/exit flip ~150 mm) and distinct
 * coincident-loop starts round equal (-3.780 s phantom
 * skip)). `exact = false` keeps the old 3 dp form for
 * modelling stored records. */
export function loopStartMm(segs: ClassSeg[], exact = true): [number, number] | null {
  const R = (v: number) => (exact ? (v === 0 ? 0 : v) : pyRound(v, 3));
  if (!segs.length) return null;
  for (const s of segs) {
    if (s.kind !== "poly") {
      const p = segEnds(s)[0]!;
      return [R(p.x), R(p.y)];
    }
  }
  const p = segEnds(segs[0]!)[0]!;
  return [R(p.x), R(p.y)];
}

/** Winding of a loop: true when counter-clockwise, false when
 * clockwise, null when the wire has no segments or is
 * degenerate (step_to_vcarve.py _loop_ccw; V4.24 slice 8). The
 * signed area of the wire vertices (arc endpoints stand in for
 * arcs — only the sign matters), the same rule
 * pocketCornerAngles uses for its theta. A lone circle has one
 * segment and one start point, so the segment-start area
 * degenerates to zero — fall back to the densified poly's
 * signed area (same wire, same order) when `poly` is given.
 * Without it a circular island pocket has no winding and the
 * island model falls back to the MRR (the real-container
 * annulus: its outer loop is a lone circle). */
export function loopCcw(segs: ClassSeg[], poly?: Pt[]): boolean | null {
  if (!segs.length) return null;
  const pts = segs.map((s) => segEnds(s)[0]!);
  let area2 = 0;
  for (let i = 0; i < pts.length; i++) {
    const p0 = pts[i]!;
    const p1 = pts[(i + 1) % pts.length]!;
    area2 += p0.x * p1.y - p1.x * p0.y;
  }
  if (Math.abs(area2) > 1e-12) return area2 > 0;
  if (poly !== undefined && poly.length >= 3) {
    let pArea2 = 0;
    for (let i = 0; i < poly.length; i++) {
      const p0 = poly[i]!;
      const p1 = poly[(i + 1) % poly.length]!;
      pArea2 += p0.x * p1.y - p1.x * p0.y;
    }
    if (Math.abs(pArea2) > 1e-12) return pArea2 > 0;
  }
  return null;
}

/** (start, outward) of a loop: the entry start from
 * loopStartMm and the unit OUTWARD normal at that start (out
 * of the loop's interior), or (start, null) when the normal
 * cannot be determined (step_to_vcarve.py
 * _loop_start_outward_mm; V4.24 slice 8). The normal comes
 * from the densified poly's local direction at the start vertex
 * (uniform across segment kinds) combined with the loop's
 * winding: for a CW loop the outward normal is the LEFT normal
 * of the travel direction, for a CCW loop the RIGHT normal.
 * The planner offsets an island's loop start by toolR along
 * this normal to get the island contour's entry point (the
 * generator's reverseContour(offsetLoop(isl.loop, toolR))
 * starts there). A lone circle has no travel direction; its
 * outward normal is the radial from the centre to the start.
 * null (either element) when the wire has no segments or the
 * start is not a poly vertex — the planner then falls back to
 * the MRR. */
export function loopStartOutwardMm(
  segs: ClassSeg[],
  poly: Pt[],
  exact = true,
): [[number, number] | null, [number, number] | null] {
  const R = (v: number) => (exact ? (v === 0 ? 0 : v) : pyRound(v, 3));
  const start = loopStartMm(segs, exact);
  if (start === null) return [null, null];
  if (segs.length === 1 && segs[0]!.kind === "circle") {
    const { c, r } = segs[0]!;
    const dx = start[0] - c.x;
    const dy = start[1] - c.y;
    const n = Math.hypot(dx, dy);
    if (n <= 1e-9) return [start, null];
    return [start, [R(dx / n), R(dy / n)]];
  }
  if (!poly || poly.length < 3) return [start, null];
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i]!;
    const p1 = poly[(i + 1) % poly.length]!;
    area2 += p0.x * p1.y - p1.x * p0.y;
  }
  if (Math.abs(area2) <= 1e-12) return [start, null];
  const ccw = area2 > 0;
  // The start is a segment endpoint, hence a poly vertex; find
  // it (0.01 mm — the same tolerance the generator's
  // islandKeep uses for its wallOff test).
  let bi: number | null = null;
  let bd: number | null = null;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const d = Math.hypot(p.x - start[0], p.y - start[1]);
    if (bd === null || d < bd) {
      bi = i;
      bd = d;
    }
  }
  if (bi === null || (bd ?? Infinity) > 0.01) {
    // Fallback: the start vertex is missing from the poly by one
    // sample step — wireSamplePoints samples i/12 of the way,
    // NOT including the endpoint, so a REVERSED edge's oriented
    // start (its underlying end) is never sampled, and the
    // nearest poly point sits a full step away (measured 0.125
    // mm on a 1.5 mm edge, 0.52 mm on the P02 facing arc).
    // Compute the direction from the start SEG instead: the
    // segs are chained, so the start seg leaves the start
    // vertex in traversal direction. The outward is the same
    // left/right normal rule as the poly path. (V4.24 E3
    // entry/exit redesign: the P02 facing and D35 pocket anchors
    // were null without this — the facing fell back to its
    // centroid and over-priced its two jumps by +92 mm.)
    const sSeg = segs.find((s) => s.kind !== "poly") ?? segs[0]!;
    if (sSeg.kind === "line") {
      const dx = sSeg.p2.x - sSeg.p1.x;
      const dy = sSeg.p2.y - sSeg.p1.y;
      const m = Math.hypot(dx, dy);
      if (m <= 1e-9) return [start, null];
      const ux = dx / m;
      const uy = dy / m;
      if (ccw) return [start, [R(uy), R(-ux)]];
      return [start, [R(-uy), R(ux)]];
    }
    if (sSeg.kind === "arc") {
      // Traversal sense: a convex arc (centre inside the loop)
      // runs with the loop; a concave arc runs against it
      // (classSegsToGeomSegs). CCW traversal enters at a0 with
      // the CCW tangent; CW traversal enters at a1 with the CW
      // tangent (which also corrects the start when loopStartMm's
      // a0-point is the arc's exit, not its entry).
      const inside = pointInPolygon(sSeg.c.x, sSeg.c.y, poly);
      const travCcw = inside === ccw;
      const aDeg = travCcw ? sSeg.a0 : sSeg.a1;
      const a = (aDeg * Math.PI) / 180;
      const ux = travCcw ? -Math.sin(a) : Math.sin(a);
      const uy = travCcw ? Math.cos(a) : -Math.cos(a);
      const entry: [number, number] = [
        R(sSeg.c.x + sSeg.r * Math.cos(a)),
        R(sSeg.c.y + sSeg.r * Math.sin(a)),
      ];
      if (ccw) return [entry, [R(uy), R(-ux)]];
      return [entry, [R(-uy), R(ux)]];
    }
    return [start, null];
  }
  const n = poly.length;
  let dx = poly[(bi + 1) % n]!.x - poly[bi]!.x;
  let dy = poly[(bi + 1) % n]!.y - poly[bi]!.y;
  if (Math.hypot(dx, dy) <= 1e-9) {
    dx = poly[bi]!.x - poly[(bi - 1 + n) % n]!.x;
    dy = poly[bi]!.y - poly[(bi - 1 + n) % n]!.y;
  }
  const m = Math.hypot(dx, dy);
  if (m <= 1e-9) return [start, null];
  const ux = dx / m;
  const uy = dy / m;
  // CW loop: outward is the left normal of travel; CCW loop:
  // the right normal (the void is on the loop's outside, and
  // the interior sits on the left for CCW, on the right for CW).
  if (ccw) return [start, [R(uy), R(-ux)]];
  return [start, [R(-uy), R(ux)]];
}

/** The offset direction vector v at a loop's start (V4.26
 * exitanchor): the generator's inward-offset contour starts
 * at start - d*v for offset d, where v = fac*bisector —
 * fac = 1/sin(theta/2), theta the start vertex's interior
 * angle, bisector the unit outward bisector. In terms of
 * the adjacent edges' unit outward normals uPrev/uNext,
 * v = 2*(uPrev + uNext)/|uPrev + uNext|^2 (tangent/circle
 * start: v is the unit radial; 90-degree corner: |v| =
 * sqrt(2), v = uPrev + uNext; concave notch: the same
 * formula, verified against offsetLoop on synth loops).
 * Ring starts march along this ray, so the pocket exit
 * (innermost ring start) is start - (wallOff + march)*v.
 * The unit outward normal alone (loopStartOutwardMm) prices
 * the entry a full toolR off at a corner start (measured
 * 6.350 mm at EM12.70, machined pockets).
 *
 * uPrev/uNext come from the densified poly's edges into and
 * out of the start vertex, with the winding normal rule
 * loopStartOutwardMm uses. When the start is not a poly
 * vertex (the reversed-edge sampling gap) or the poly is
 * degenerate, falls back to the unit outward normal — no
 * worse than the pre-exitanchor anchor. |v| is capped at 4
 * (a spike corner's miter runs far past where the
 * generator's offset trim keeps it; the cap bounds the
 * anchor error instead of pricing a phantom point). null
 * when even the outward normal is unknown. */
export function loopOffsetDirMm(segs: ClassSeg[], poly: Pt[], exact = true): [number, number] | null {
  const R = (v: number) => (exact ? (v === 0 ? 0 : v) : pyRound(v, 3));
  const [start, u] = loopStartOutwardMm(segs, poly, exact);
  if (start === null || u === null) return null;
  if (segs.length === 1 && segs[0]!.kind === "circle") return u;
  if (!poly || poly.length < 3) return u;
  let area2 = 0;
  for (let i = 0; i < poly.length; i++) {
    const p0 = poly[i]!;
    const p1 = poly[(i + 1) % poly.length]!;
    area2 += p0.x * p1.y - p1.x * p0.y;
  }
  if (Math.abs(area2) <= 1e-12) return u;
  const ccw = area2 > 0;
  let bi: number | null = null;
  let bd: number | null = null;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const d = Math.hypot(p.x - start[0], p.y - start[1]);
    if (bd === null || d < bd) {
      bi = i;
      bd = d;
    }
  }
  if (bi === null || (bd ?? Infinity) > 0.01) return u;
  const n = poly.length;
  const normalOf = (dx: number, dy: number): [number, number] | null => {
    const m = Math.hypot(dx, dy);
    if (m <= 1e-9) return null;
    const ux = dx / m;
    const uy = dy / m;
    return ccw ? [uy, -ux] : [-uy, ux];
  };
  // Adjacent poly edges, skipping duplicate points.
  let prev = poly[(bi - 1 + n) % n]!;
  for (let k = 2; k <= n && Math.hypot(prev.x - start[0], prev.y - start[1]) <= 1e-9; k++) {
    prev = poly[(bi - k + 2 * n) % n]!;
  }
  let next = poly[(bi + 1) % n]!;
  for (let k = 2; k <= n && Math.hypot(next.x - start[0], next.y - start[1]) <= 1e-9; k++) {
    next = poly[(bi + k) % n]!;
  }
  const uPrev = normalOf(start[0] - prev.x, start[1] - prev.y);
  const uNext = normalOf(next.x - start[0], next.y - start[1]);
  if (uPrev === null || uNext === null) return u;
  const sx = uPrev[0] + uNext[0];
  const sy = uPrev[1] + uNext[1];
  const s2 = sx * sx + sy * sy;
  if (s2 <= 1e-12) return u;
  let vx = (2 * sx) / s2;
  let vy = (2 * sy) / s2;
  const vm = Math.hypot(vx, vy);
  if (vm > 4) {
    vx *= 4 / vm;
    vy *= 4 / vm;
  }
  return [R(vx), R(vy)];
}

/** The facing outline as seg tuples (V4.26 facingexitchord):
 * the profile loop E3 replicates facingRaster over to price
 * the facing exit at the flown last run end. One outline
 * (the profile loop); merged layers concatenate per outline
 * in mergeLayerEstimate. Line [0, x1, y1, x2, y2], arc
 * [1, cx, cy, r, a0, a1, ccw01] in radians — the geometry
 * Seg form (classSegsToGeomSegs: ClassSeg arcs store a0->a1
 * CCW in degrees, traversal direction from centre-in-poly).
 * A lone circle is a full arc. A freeform (poly) chain —
 * a discretised spline/ellipse edge — expands to its chord
 * line tuples in wire order (V4.26 facingpolyoutline): the
 * DXF carries the chain as an LWPOLYLINE and the generator
 * flies exactly those chords (appendLwplSegs), so the
 * tuples are the flown outline, not an approximation of
 * the spline. The tuple list is rotated to the generator's
 * seam: the DXF reader collects LINE/ARC segs first and
 * appends LWPOLYLINE chords after (appendLwplSegs), and
 * assemble starts the loop at the first seg — so a mixed
 * wire's contour starts at its first line/arc seg (the
 * loopStartMm start), an all-poly wire's at its first
 * chord. Wire-order tuples would seam the replicated
 * contour at the first poly chord instead, where
 * offsetLoop can vanish on a contour the generator flies.
 * Null only for no segs or a full circle inside
 * a multi-seg wire (degenerate, no tuple form) — E3 keeps
 * the chord/parity price there. Coords/radius exact
 * (unrounded, V4.26 facingexactcoord); arc angles rounded
 * 9 dp on every wire. Angles (V4.26
 * facingarc9dp): at 6 dp the arc endpoint mismatch
 * (~3e-6 mm) can vanish the replicated contour on a wire
 * whose generator contour flies — measured first on a
 * mixed arc+poly wire (entry priced at the first raster
 * run, 15.524 mm off, where 7 dp already survives), then
 * on production outlined wires (machined FACING EM6.35/
 * EM3.175 entry 68.973/70.672 mm off, kookabus facings
 * EM1.5875 4.359/4.359/0.253 off; corpus 18 vanishes at
 * 6 dp, 0 at 9 dp, raster unchanged). Coords/radius
 * (V4.26 facingcoord3dp): at 3 dp the line/arc endpoint
 * mismatch reaches 0.001 mm and vanishes/shifts the
 * replicated contour on any wire whose coords are not
 * 3 dp-aligned (production corpus aligned: 234 checks,
 * delta <=2.83e-7, vanish 0; synthetic boundary/general
 * wires 4686 checks, vanish 151 at 3 dp, contour shift
 * to 0.169 mm, entry to 71.532 mm off). Exact coords
 * (facingexactcoord): 9 dp coords still perturb
 * offsetLoop on general-coordinate huge wires (extra
 * vanish 71/240 with exact angles, 145/240 with 9 dp
 * angles; exact coords + exact angles 0, bit-exact
 * replica) — exact coords remove the coord perturbation
 * and compose with hugeradiusangle's exact angles. Old
 * estimates carrying 6 dp angles / 3 dp or 9 dp coords
 * price exactly as before. */
export function facingOutlinesMm(
  segs: ClassSeg[],
  poly: Pt[],
): FacingSegTuple[][] | null {
  if (!segs.length) return null;
  if (segs.length === 1 && segs[0]!.kind === "circle") {
    const c = segs[0]!;
    return [
      [
        [
          1,
          c.c.x,
          c.c.y,
          c.r,
          0,
          pyRound(Math.PI * 2, 9),
          1,
        ],
      ],
    ];
  }
  if (segs.some((s) => s.kind === "poly")) {
    // Poly-bearing wire: expand each chain to its chords,
    // converting line/arc segs exactly as classSegsToGeomSegs
    // does (arc traversal from centre-in-poly vs winding).
    if (!poly.length) return null;
    const loopCCW = polySignedArea(poly) > 0;
    const groups: FacingSegTuple[][] = [];
    for (const s of segs) {
      const tuples: FacingSegTuple[] = [];
      groups.push(tuples);
      if (s.kind === "circle") return null;
      if (s.kind === "line") {
        tuples.push([
          0,
          s.p1.x,
          s.p1.y,
          s.p2.x,
          s.p2.y,
        ]);
      } else if (s.kind === "arc") {
        const ccw = pointInPolygon(s.c.x, s.c.y, poly) === loopCCW;
        const a0 = (s.a0 * Math.PI) / 180;
        const a1 = (s.a1 * Math.PI) / 180;
        tuples.push([
          1,
          s.c.x,
          s.c.y,
          s.r,
          pyRound(ccw ? a0 : a1, 9),
          pyRound(ccw ? a1 : a0, 9),
          ccw ? 1 : 0,
        ]);
      } else {
        for (let i = 0; i + 1 < s.pts.length; i++) {
          tuples.push([
            0,
            s.pts[i]!.x,
            s.pts[i]!.y,
            s.pts[i + 1]!.x,
            s.pts[i + 1]!.y,
          ]);
        }
      }
    }
    const seam = segs.findIndex((s) => s.kind !== "poly");
    const ordered =
      seam > 0 ? [...groups.slice(seam), ...groups.slice(0, seam)] : groups;
    const tuples = ordered.flat();
    return tuples.length ? [tuples] : null;
  }
  const geomSegs = classSegsToGeomSegs(segs, poly);
  if (geomSegs === null) return null;
  return [
    geomSegs.map((s): FacingSegTuple =>
      s.kind === "line"
        ? [
            0,
            s.p1.x,
            s.p1.y,
            s.p2.x,
            s.p2.y,
          ]
        : [
            1,
            s.c.x,
            s.c.y,
            s.r,
            pyRound(s.a0, 9),
            pyRound(s.a1, 9),
            s.ccw ? 1 : 0,
          ],
    ),
  ];
}

/** The profile loop's farthest point + outward unit (V4.24 E3
 * entry/exit redesign): the design loop's entry anchor — the
 * point the generator's profile contour starts at, and the
 * direction the lead-in ramp leaves along.
 *
 * The generator (buildProfile) rotates the outer contour to
 * start at farthestPoint(reverseContour(offsetLoopAll(loop,
 * toolR))): the offset normalizes winding to CCW and the
 * reversal visits the corners in design order rotated by one
 * vertex. The classifier reproduces that traversal WITHOUT the
 * offset (the tool is not chosen at classify time): on the
 * densified point list, with the design centroid, R = the
 * farthest distance, eps = 1e-6 * max(R, 1) (farthestPoint's
 * band — first point in traversal order within it):
 * - CW design: rotate the list left by the first seg's
 *   contributed points and take the first tied point.
 * - CCW design: take the first tied point in the unrotated
 *   list, EXCEPT when the first seg contains a tied point,
 *   take the LAST tied point.
 * Verified first-hand on all four corpus profiles (kookabus
 * P01/P02/P03 + the vcarve fixture): P01 TL, P02 TL, P03 BR,
 * fixture TL. Circles are safe: a lone circle's rotation is
 * the identity and the first tied point is the east point.
 *
 * The point list is the geometry loopPoints of the converted
 * segs (the same sampling farthestPoint uses) when the loop
 * converts, else the classifier's own densified poly. A loop
 * whose farthest point is an arc interior point is priced
 * from that point, not from a vertex — the vertex-only rule
 * was measured WRONG on P01 by 136 mm (the TL arc's
 * densified peak (34.24, 135.92) beats the farthest vertex
 * (170.70, 134.28) by 0.5 mm).
 *
 * Caveats (filed, follow-up (f)): the offset loop's sampled
 * centroid can break ties strictly in ways the design loop
 * cannot see (P01's offset centroid is shifted +0.93/-0.71,
 * favouring TL) — the rule coincides with the generator on
 * the corpus but is not proven on a wider one. null when the
 * loop is empty, the winding is unknown, or the farthest
 * point coincides with the centroid. */
export function profileFarthestMm(
  segs: ClassSeg[],
  poly: Pt[],
): { start_mm: [number, number]; outward_mm: [number, number] } | null {
  // Exact anchor (V4.26 profilepocketislandanchor3dp):
  // the farthest point + outward unit are geometry like
  // the facing anchor — at 3 dp entry/exit price a
  // phantom point and the profile_anchors agreement /
  // cap gates read a rounded record against exact
  // outlines/bbox. -0 normalizes to 0, as loopStartMm.
  const exactV = (v: number) => (v === 0 ? 0 : v);
  if (!segs.length || !poly.length) return null;
  // A lone circle: the east point, radial outward. The
  // rotation is the identity (k = the point count) and the
  // first tied point is the east point either way.
  if (segs.length === 1 && segs[0]!.kind === "circle") {
    const circ = segs[0]!;
    return {
      start_mm: [exactV(circ.c.x + circ.r), exactV(circ.c.y)],
      outward_mm: [1, 0],
    };
  }
  // The densified traversal-order point list: the geometry
  // loopPoints when the loop converts (the generator's own
  // sampling), else the classifier's poly.
  let pts: Pt[];
  let k: number;
  const geom = classSegsToGeomSegs(segs, poly);
  if (geom !== null) {
    pts = loopPoints({ segs: geom });
    k = segPoints(geom[0]!).length - 1;
  } else {
    pts = poly;
    k = Math.max(1, Math.round(poly.length / segs.length));
  }
  if (!pts.length) return null;
  const area = areaOf(pts);
  if (Math.abs(area) <= 1e-12) return null;
  const ccw = area > 0;
  const c = {
    x: pts.reduce((a, p) => a + p.x, 0) / pts.length,
    y: pts.reduce((a, p) => a + p.y, 0) / pts.length,
  };
  const ds = pts.map((p) => Math.hypot(p.x - c.x, p.y - c.y));
  const R = Math.max(...ds);
  if (R <= 1e-9) return null;
  const eps = 1e-6 * Math.max(R, 1);
  const isTied = ds.map((d) => d >= R - eps);
  let F: Pt;
  if (!ccw) {
    const rot = [...pts.slice(k), ...pts.slice(0, k)];
    const dsr = rot.map((p) => Math.hypot(p.x - c.x, p.y - c.y));
    const idx = dsr.findIndex((d) => d >= R - eps);
    if (idx < 0) return null;
    F = rot[idx]!;
  } else {
    const firstIdx = isTied.indexOf(true);
    if (firstIdx < 0) return null;
    F = pts[firstIdx]!;
    if (segs.length > 1 && isTied.slice(0, k).some(Boolean)) {
      F = pts[isTied.lastIndexOf(true)]!;
    }
  }
  const dx = F.x - c.x;
  const dy = F.y - c.y;
  const m = Math.hypot(dx, dy);
  if (m <= 1e-9) return null;
  return {
    start_mm: [exactV(F.x), exactV(F.y)],
    outward_mm: [exactV(dx / m), exactV(dy / m)],
  };
}

/** The profile wire as est outline records (v426outlinethread):
 * the classifier segment stream in the job-format tuple form
 * (OutlineSegRecord). Exact coordinates/radii/angles
 * (v426outline3dpexact: at 3 dp a pinched wire's neck
 * 6.3492 recorded as exactly 2*wallOff and priced the bare
 * form instead of the flown lobe split, -11.742 s; the
 * neighbour cap is continuous in the outline but exact
 * emission keeps the priced cap the flown cap). Arc angles
 * stay in degrees with the CCW span the stream carries; a
 * poly keeps its discretised chords (the same chords the
 * DXF LWPOLYLINE carries to the generator). The planner
 * prices the neighbour-outline lead-in cap from these
 * records; the facing est does not carry them. A stored
 * 3 dp record is the record and prices as before. */
export function outlineSegRecords(segs: ClassSeg[]): OutlineSegRecord[] {
  const exactV = (v: number) => (v === 0 ? 0 : v);
  return segs.map((s): OutlineSegRecord => {
    switch (s.kind) {
      case "line":
        return ["L", exactV(s.p1.x), exactV(s.p1.y), exactV(s.p2.x), exactV(s.p2.y)];
      case "arc":
        return ["A", exactV(s.c.x), exactV(s.c.y), exactV(s.r), exactV(s.a0), exactV(s.a1)];
      case "circle":
        return ["C", exactV(s.c.x), exactV(s.c.y), exactV(s.r)];
      case "poly":
        return ["P", ...s.pts.flatMap((p) => [exactV(p.x), exactV(p.y)])];
    }
  });
}

/** Tuple-record list a merge concat may spread
 * (v426copyarrayguard): a hostile non-array stored value
 * prices as the absent record and non-array entries drop
 * with legit siblings standing — the older concat cases
 * spread raw, so a number/object threw and a string
 * spread into invented char entries, while the newer
 * cases (corner_angles_deg, edge_ys_mm, ...) already
 * guard with Array.isArray. Values pass raw; consumers
 * guard degenerate forms. Legit lists unchanged. */
function tupleRecords<T extends readonly unknown[]>(v: unknown): T[] {
  return Array.isArray(v) ? v.filter((r): r is T => Array.isArray(r)) : [];
}

/** Merge a second pocket/profile estimate into an existing
 * layer estimate — the est fold of `addLayer` (V4.24 slice 3):
 * two pockets/slots sharing one layer (same depth) merge into
 * one toolpath entry; time estimates add, the fit test takes
 * the narrowest. A line-for-line port of V3's est merge
 * (step_to_vcarve.py, the `_layer_index` branch). Extracted
 * from `addLayer` so the fold is directly testable — the merge
 * concatenate case for `corner_angles_deg` was covered-by-
 * construction only, and the `island_count` case was missing
 * entirely (a merged island pocket silently lost its estimator
 * guard). Mutates `e0` in place. */
export function mergeLayerEstimate(e0: LayerEstimate, incomingIn: LayerEstimate): void {
  // v426descriptorsanitize: sanitize both sides' descriptors
  // before the fold — a hostile stored record must not sum
  // NaN/Infinity into the merged est or shrink the bbox union
  // with an inverted box. The incoming side is copied first
  // (the fold never mutates it); legit records fold exactly
  // as before. Either side's area may already be a per-loop
  // sum (e0 merged by an earlier fold, incoming a multi-loop
  // emit), so the single-outline area <= bbox-area check
  // does not apply here — it clobbered a legit merged sum
  // back to the union bbox area on the third fold.
  sanitizeDescriptorsInPlace(e0, { areaIsLoopSum: true });
  const incoming: LayerEstimate = { ...incomingIn };
  sanitizeDescriptorsInPlace(incoming, { areaIsLoopSum: true });
  if (e0.notches !== undefined) e0.notches = sanitizeNotches(e0.notches);
  if (e0.loop_rings !== undefined) e0.loop_rings = sanitizeLoopRings(e0.loop_rings);
  if (incoming.notches !== undefined) incoming.notches = sanitizeNotches(incoming.notches);
  if (incoming.loop_rings !== undefined) incoming.loop_rings = sanitizeLoopRings(incoming.loop_rings);
  // v426descriptorproducerstats: the vcarve stat groups fold
  // outside the per-key loop below (which has no stat cases):
  // legit groups sum, hostile/one-sided groups drop to the
  // absent fallback instead of propagating or vanishing.
  mergeVCarveStats(e0, incoming);
  // V4.26 facingexitchord: the outline set is all-or-nothing
  // — if either side lacks facing_outlines_mm (an old
  // estimate, or a degenerate wire), the merged
  // set is unknown and the key drops, so E3 falls back to
  // the chord/parity price instead of pricing a subset.
  // (The per-key loop below only sees incoming keys, so the
  // missing-incoming side must be handled here.)
  if (
    (e0.facing_outlines_mm === undefined) !==
    (incoming.facing_outlines_mm === undefined)
  ) {
    delete e0.facing_outlines_mm;
  }
  // v426tabbedfirstseg + v426grainfirstseg: the climb and
  // reversed first-segment records + long axis describe a
  // SINGLE contour's placed-0 diagonal; a merged layer is
  // multi-contour (placed-0 loops fly flat exact), so all
  // three drop on any merge. The incoming keys are likewise
  // not copied (the skip in the loop below).
  delete e0.first_seg_mm;
  delete e0.first_seg_rev_mm;
  delete e0.loop_long_axis;
  // v426filledkinkedarc: the kink record is all-or-nothing
  // per outline set, like facing_outlines_mm — a side
  // without it (tangent/notch-less outline, old estimate)
  // makes the merged record incomplete, so the fields drop
  // and the linear price stands rather than pricing a
  // subset of outlines.
  const kinkIncomplete =
    (e0.filled_kink_arcs === undefined) !==
    (incoming.filled_kink_arcs === undefined);
  if (kinkIncomplete) {
    delete e0.filled_kink_base_delta;
    delete e0.filled_kink_arcs;
    delete e0.filled_kink_dmax_mm;
  }
  // v426bayclipmirror: the bay record describes ONE loop;
  // a merged layer is multi-loop and the estimator's bay
  // admission is single-loop only — drop it at the fold.
  delete e0.bay_outer_mm;
  // v426firstsegpiecewise: the piecewise first-segment
  // records + long axis describe a SINGLE contour's
  // placed-0 diagonal; a merged layer is multi-contour
  // (placed-0 loops reposition/plunge to zBot and fly
  // flat exact), so all three drop on any merge. The
  // incoming keys are likewise not copied (the skip in
  // the loop; the default case must not resurrect them).
  // Composition: first_seg_mm / first_seg_rev_mm
  // (tabbed/grainfirstseg) drop alongside at the merge.
  delete e0.first_seg_pw_mm;
  delete e0.first_seg_rev_pw_mm;
  delete e0.loop_long_axis;
  // v426windingtombstone: a dropped/hostile/incomplete
  // side tombstones (null) instead of leaving a subset
  // record a later merge resurrects as proven — winding
  // true/false/true re-copied true, hostile islands/child
  // sides left the first list priced as the union, and
  // island count/list mismatches healed by merging. Null
  // never resurrects (merge and classify post-hoc both
  // respect it); consumers refuse null as absent. Absent
  // sides stand: islands/winding/child are conditional-
  // emission fields (absent = non-island/child-less
  // pocket, completed post-hoc after addLayer merges an
  // incoming est carrying none of the three), so absent
  // is proven-none, not unknown. An islands side is
  // proven only as absent-with-no-count or a list whose
  // length matches island_count.
  const islandSideProven = (est: LayerEstimate): boolean =>
    est.islands === undefined
      ? est.island_count === undefined || est.island_count === 0
      : Array.isArray(est.islands) &&
        est.island_count === est.islands.length;
  const islandsTombstone =
    !islandSideProven(e0) || !islandSideProven(incoming);
  if (islandsTombstone) e0.islands = null;
  const childTombstone =
    (e0.child_outers !== undefined && !Array.isArray(e0.child_outers)) ||
    (incoming.child_outers !== undefined &&
      !Array.isArray(incoming.child_outers));
  if (childTombstone) e0.child_outers = null;
  const windingTombstone =
    (e0.winding_ccw !== undefined && typeof e0.winding_ccw !== "boolean") ||
    (incoming.winding_ccw !== undefined &&
      typeof incoming.winding_ccw !== "boolean") ||
    (typeof e0.winding_ccw === "boolean" &&
      typeof incoming.winding_ccw === "boolean" &&
      e0.winding_ccw !== incoming.winding_ccw);
  if (windingTombstone) e0.winding_ccw = null;
  // v426startmmresurrect: the pocket-island outer start
  // is a COMMON start (classify post-hoc copies it only
  // when every island pocket sharing the layer agrees),
  // so under pocket semantics a differing/hostile/null
  // merge side tombstones it to null instead of leaving
  // the first side's subset start priced as proven, and
  // an absent-first record copies the proven incoming
  // start (the winding fold's rule). Pocket semantics:
  // island fields on either side, or no outward anchor
  // pair on either side, or a first-side start with no
  // outward (a pocket-form start). A profile/facing
  // anchor pair (start+outward) is the FIRST contour's
  // anchor — a differing incoming anchor is the second
  // contour, expected, first stands; absent-first never
  // copies it as the entry. Absent incoming stands
  // (production non-island pocket form, post-hoc
  // completes); agreeing sides stand exact.
  const islandFields = (est: LayerEstimate): boolean =>
    est.islands !== undefined ||
    est.island_count !== undefined ||
    est.winding_ccw !== undefined ||
    est.child_outers !== undefined;
  const pocketStart =
    islandFields(e0) ||
    islandFields(incoming) ||
    (e0.outward_mm === undefined && incoming.outward_mm === undefined) ||
    (e0.start_mm !== undefined && e0.outward_mm === undefined);
  if (pocketStart) {
    const a = e0.start_mm;
    const b = incoming.start_mm;
    if (
      (a !== undefined && !plausibleRecordPoint(a)) ||
      (b !== undefined && !plausibleRecordPoint(b)) ||
      (plausibleRecordPoint(a) &&
        plausibleRecordPoint(b) &&
        (a[0] !== b[0] || a[1] !== b[1]))
    ) {
      e0.start_mm = null;
    } else if (a === undefined && plausibleRecordPoint(b)) {
      e0.start_mm = [b[0], b[1]];
    }
  }
  // Arc-cluster indices point into contour_arcs; the incoming
  // outline's clusters re-index by the arcs already merged
  // (captured before the fold, so key order cannot skew it).
  const arcOffset = e0.contour_arcs?.length ?? 0;
  for (const [k, v] of Object.entries(incoming) as [keyof LayerEstimate, unknown][]) {
    if (
      k === "first_seg_mm" || k === "first_seg_rev_mm" ||
      k === "first_seg_pw_mm" || k === "first_seg_rev_pw_mm" ||
      k === "loop_long_axis"
    ) {
      continue;
    } else if (k === "perimeter_mm" || k === "area_mm2") {
      // Unrounded sum (V4.26 facingminwidth3dp): exact
      // profile/facing descriptors survive the fold; a sum
      // of 3 dp records is the same 3 dp record up to fp
      // dust, which the consumer tolerances absorb.
      (e0 as Record<string, number>)[k] = ((e0[k] as number) ?? 0) + (v as number);
    } else if (k === "min_width_mm") {
      // Unrounded min-fold, same reason: the tightest
      // width governs the facing fits/vanish gates exact.
      (e0 as Record<string, number>)[k] = Math.min((e0[k] as number) ?? (v as number), v as number);
    } else if (k === "inradius_mm") {
      // V4.24 inradius slice: min-fold, like min_width_mm — the
      // tightest loop governs the layer's tool (V3's est merge).
      // The estimator's no-ring guard reads it only on
      // single-loop layers: a multi-loop layer cuts iff ANY loop
      // forms a ring, so a min-folded inradius must not zero it
      // (kookabus D0.60's loops 5/6 are 0.328 mm at the neck).
      (e0 as Record<string, number>)[k] = pyRound(Math.min((e0[k] as number) ?? (v as number), v as number), 3);
    } else if (k === "corner_radius_mm") {
      const cur = e0[k] as number | null | undefined;
      if (v === null || v === undefined) {
        if (cur === undefined) (e0 as Record<string, unknown>)[k] = null;
      } else if (cur === null || cur === undefined) {
        (e0 as Record<string, unknown>)[k] = v;
      } else {
        (e0 as Record<string, unknown>)[k] = pyRound(Math.min(cur, v as number), 3);
      }
    } else if (k === "floor_fillet_radius_mm") {
      // V4.17: same min-fold as corner_radius_mm — the
      // tightest floor fillet governs the bull-nose.
      const cur = e0[k] as number | null | undefined;
      if (v === null || v === undefined) {
        if (cur === undefined) (e0 as Record<string, unknown>)[k] = null;
      } else if (cur === null || cur === undefined) {
        (e0 as Record<string, unknown>)[k] = v;
      } else {
        (e0 as Record<string, unknown>)[k] = pyRound(Math.min(cur, v as number), 3);
      }
    } else if (k === "notches") {
      e0.notches = [...sanitizeNotches(e0.notches ?? []), ...sanitizeNotches((v as PocketNotch[]) ?? [])];
    } else if (k === "filled_tip_arcs") {
      // Filled-outline tangent arcs concatenate per outline,
      // like notches (v426filledtipaddback) — estPocketFilled
      // is single-loop only, so a merged list is read only
      // where the merged layer still reads one loop.
      e0.filled_tip_arcs = [
        ...(Array.isArray(e0.filled_tip_arcs) ? e0.filled_tip_arcs : []),
        ...(Array.isArray(v) ? (v as [number, number][]) : []),
      ];
    } else if (k === "filled_kink_base_delta") {
      if (!kinkIncomplete) {
        e0.filled_kink_base_delta = pyRound(
          (e0.filled_kink_base_delta ?? 0) + (v as number), 3);
      }
    } else if (k === "filled_kink_arcs") {
      if (!kinkIncomplete) {
        e0.filled_kink_arcs = [
          ...tupleRecords<[number, number, number, number, number, number]>(e0.filled_kink_arcs),
          ...tupleRecords<[number, number, number, number, number, number]>(v),
        ];
      }
    } else if (k === "filled_kink_dmax_mm") {
      if (!kinkIncomplete) {
        e0.filled_kink_dmax_mm = Math.min(
          e0.filled_kink_dmax_mm ?? (v as number), v as number);
      }
    } else if (k === "loop_rings") {
      // V4.24 ringfit: per-loop records concatenate in
      // classifier order, like notches — the estimator reads
      // them positionally against loop_count.
      e0.loop_rings = [...(e0.loop_rings ?? []), ...sanitizeLoopRings((v as LoopRingFit[]) ?? [])];
    } else if (k === "bbox_mm") {
      if (v !== null && v !== undefined) {
        const curB = e0.bbox_mm;
        const vb = v as [number, number, number, number];
        e0.bbox_mm =
          curB === undefined || curB === null
            ? vb
            : // Unrounded union (V4.26 facinganchor3dp): min/max
              // of 3 dp records is the same 3 dp record, and an
              // exact facing/profile bbox survives the fold.
              [
                Math.min(curB[0], vb[0]),
                Math.min(curB[1], vb[1]),
                Math.max(curB[2], vb[2]),
                Math.max(curB[3], vb[3]),
              ];
      }
    } else if (k === "shrink") {
      // Shrink sums add per loop. The degenerate cap belongs
      // at emission (loopShrink, shrinkguard §4.1), not here:
      // per-loop provenance is lost at the fold, so a hostile
      // stored/hand sum (7.06e15 + 8) deliberately stays
      // implausible and consumers price it through
      // shrinkFactor's Steiner fallback, while capped
      // classifier records sum exact (6.283 + 8 = 14.283).
      // Pinned in shrink_source_cap_census.test.ts.
      // Unrounded sum (V4.26 descriptorbbox3dp): exact
      // pocket/through shrink survives the fold; a sum of
      // 3 dp records is the same 3 dp record up to fp dust.
      (e0 as Record<string, number>)[k] = ((e0[k] as number) ?? 0) + (v as number);
    } else if (k === "contour_sharp") {
      // V4.24 facing contour-shrink: sharp sums add (per
      // outline), like shrink — a merged facing layer's sharp
      // is the sum of its outlines' sharps.
      (e0 as Record<string, number>)[k] = pyRound(((e0[k] as number) ?? 0) + (v as number), 3);
    } else if (k === "contour_round") {
      // V4.14 facing corner wedge: round sums add (per outline),
      // like the sharp sums — a merged facing layer's round is
      // the sum of its outlines' rounds.
      (e0 as Record<string, number>)[k] = pyRound(((e0[k] as number) ?? 0) + (v as number), 3);
    } else if (k === "contour_arcs") {
      // V4.24 facing contour-shrink: arc records concatenate
      // (per outline), like loop_rings — the estimator reads
      // them per arc, so the merged list is the union.
      e0.contour_arcs = [...tupleRecords<NonNullable<LayerEstimate["contour_arcs"]>[number]>(e0.contour_arcs), ...tupleRecords<NonNullable<LayerEstimate["contour_arcs"]>[number]>(v)];
    } else if (k === "contour_round_joins") {
      // V4.14 follow-up (a): round-join records concatenate
      // (per outline), like contour_arcs — the estimator reads
      // them per junction, so the merged list is the union.
      e0.contour_round_joins = [...tupleRecords<[number, number]>(e0.contour_round_joins), ...tupleRecords<[number, number]>(v)];
    } else if (k === "contour_arc_clusters") {
      // v426miterkinkprice: arc-cluster records concatenate
      // (per outline), like contour_arcs, with arc_indices
      // re-indexed into the merged contour_arcs. Hostile
      // entries (non-object / no arc_indices array) drop.
      const incomingClusters = (Array.isArray(v) ? v : []).filter(
        (c): c is NonNullable<LayerEstimate["contour_arc_clusters"]>[number] =>
          c !== null && typeof c === "object" && Array.isArray((c as { arc_indices?: unknown }).arc_indices),
      );
      e0.contour_arc_clusters = [
        ...(Array.isArray(e0.contour_arc_clusters) ? e0.contour_arc_clusters : []),
        ...incomingClusters.map((c) => ({
          ...c,
          arc_indices: c.arc_indices.map((idx) => idx + arcOffset),
        })),
      ];
    } else if (k === "contour_round_joins_out") {
      // v426farjoinland: far-join clearance records
      // concatenate (per outline), like contour_round_joins.
      e0.contour_round_joins_out = [...tupleRecords<[number, number]>(e0.contour_round_joins_out), ...tupleRecords<[number, number]>(v)];
    } else if (k === "contour_kink_joins") {
      // v426kinkstub: kink-join records concatenate (per
      // outline), like contour_round_joins — the estimator
      // reads them per junction, so the merged list is the
      // union.
      e0.contour_kink_joins = [...tupleRecords<[number, number, number]>(e0.contour_kink_joins), ...tupleRecords<[number, number, number]>(v)];
    } else if (k === "contour_outer_notches") {
      // v426trimrecord: outer-notch trim records concatenate
      // (per outline), like contour_kink_joins — the estimator
      // reads them per notch, so the merged list is the union.
      // v426trimmergedloopnotch: records may carry a loop tag
      // ([w, h, loop]); the incoming tags offset by the
      // accumulated loop_count (read before addLayer bumps
      // it) so tags stay per-loop across the merge.
      // All-or-nothing: if either side's valid records are
      // not provably tagged within its own loop_count, or
      // the accumulated loop_count is unknown (no offset can
      // be proven — a rect loop without records still
      // occupies an index), every tag strips and the
      // estimator keeps the additive price. Degenerate
      // records (non-positive/non-finite w/h) price nothing
      // in the estimator and do not poison the tag set.
      type Notch = [number, number] | [number, number, number] | [number, number, number, number] | [number, number, number, number, number] | [number, number, number, number, number, number, number];
      const incomingNotches = tupleRecords<Notch>(v);
      const e0Loops =
        Number.isInteger(e0.loop_count) && (e0.loop_count ?? 0) > 0
          ? e0.loop_count!
          : undefined;
      const inLoops =
        Number.isInteger(incoming.loop_count) && (incoming.loop_count ?? 0) > 0
          ? incoming.loop_count!
          : undefined;
      const provablyTagged = (recs: Notch[], loops: number | undefined) =>
        loops !== undefined &&
        recs.every(
          (r) =>
            !(r[0] > 0 && r[1] > 0 && Number.isFinite(r[0]) && Number.isFinite(r[1])) ||
            ((r.length === 3 && Number.isInteger(r[2]) && r[2]! >= 0 && r[2]! < loops) ||
              ((r.length === 5 || r.length === 7) && Number.isInteger(r[4]) && r[4]! >= 0 && r[4]! < loops)),
        );
      const curNotches = tupleRecords<Notch>(e0.contour_outer_notches);
      if (
        e0Loops !== undefined &&
        provablyTagged(curNotches, e0Loops) &&
        provablyTagged(incomingNotches, inLoops)
      ) {
        e0.contour_outer_notches = [
          ...curNotches.map((r) => [...r] as Notch),
          ...incomingNotches.map(
            (r) =>
              (r.length === 7 ? [r[0], r[1], r[2], r[3], r[4]! + e0Loops, r[5], r[6]] : r.length === 5 ? [r[0], r[1], r[2], r[3], r[4]! + e0Loops] : r.length === 3 ? [r[0], r[1], r[2]! + e0Loops] : r.length === 4 ? [r[0], r[1], r[2], r[3]] : [r[0], r[1]]) as Notch,
          ),
        ];
      } else {
        e0.contour_outer_notches = [...curNotches, ...incomingNotches].map(
          (r) =>
            (r.length === 7
              ? [r[0], r[1], r[2], r[3], -1, r[5], r[6]]
              : r.length >= 4
                ? [r[0], r[1], r[2], r[3]]
                : [r[0], r[1]]) as Notch,
        );
      }
    } else if (k === "contour_outer_v_notches") {
      e0.contour_outer_v_notches = [...tupleRecords<number[]>(e0.contour_outer_v_notches), ...tupleRecords<number[]>(v)] as typeof e0.contour_outer_v_notches;
    } else if (k === "contour_outer_channels") {
      // v426nonrecttrimrecord: outer-channel trim records
      // concatenate (per outline), like contour_outer_notches.
      e0.contour_outer_channels = [...tupleRecords<[number, number, number, number]>(e0.contour_outer_channels), ...tupleRecords<[number, number, number, number]>(v)];
    } else if (k === "contour_outer_lobe_windows") {
      // v426lobewindowprice: lobe-window records concatenate (per outline), like channels.
      e0.contour_outer_lobe_windows = [...tupleRecords<number[]>(e0.contour_outer_lobe_windows), ...tupleRecords<number[]>(v)];
    } else if (k === "contour_short_segments") {
      // v426shortsegmentrecord: short mixed-segment records
      // concatenate (per outline), like contour_outer_notches.
      e0.contour_short_segments = [...(Array.isArray(e0.contour_short_segments) ? e0.contour_short_segments.filter((x) => typeof x === "number") : []), ...(Array.isArray(v) ? (v as number[]).filter((x) => typeof x === "number") : [])];
    } else if (k === "contour_outer_lobes") {
      // v426elbowlobeband: lobe-band records concatenate
      // (per outline), like contour_outer_notches.
      e0.contour_outer_lobes = [...tupleRecords<number[]>(e0.contour_outer_lobes), ...tupleRecords<number[]>(v)];
    } else if (k === "contour_inward_max_mm") {
      // v426islandchannelrecord: the inward vanish is a
      // single-outline threshold — a merged est's contour
      // is the sum over outlines, so one outline's vanish
      // must not zero the others. The merged set is
      // unknown and the key drops (the facing_outlines_mm
      // pattern); estFacing prices as today. The
      // incoming-missing side is handled after the loop.
      delete e0.contour_inward_max_mm;
    } else if (k === "contour_stair_treads") {
      // v426stairtreadcompose: stair-tread composition
      // records concatenate (per outline), like
      // contour_outer_notches. Array-only concat (fix
      // round, verifier §5.1): a hostile non-array side
      // contributes nothing — spreading it throws ({a:1})
      // or corrupts ("x" into char records).
      e0.contour_stair_treads = [
        ...(Array.isArray(e0.contour_stair_treads) ? e0.contour_stair_treads : []),
        ...(Array.isArray(v) ? (v as number[][]) : []),
      ];
    } else if (k === "contour_land_risers") {
      // v426stairtreadcompose: land-riser composition
      // records concatenate (per outline), like
      // contour_outer_notches. Array-only concat, like
      // contour_stair_treads above.
      e0.contour_land_risers = [
        ...(Array.isArray(e0.contour_land_risers) ? e0.contour_land_risers : []),
        ...(Array.isArray(v) ? (v as [number, number, number, number][]) : []),
      ];
    } else if (k === "contour_outer_bottom_notches") {
      // v426shallowbottomtrim: bottom-notch trim records
      // concatenate (per outline), like contour_outer_v_notches.
      e0.contour_outer_bottom_notches = [...tupleRecords<[number, number, number, number, number]>(e0.contour_outer_bottom_notches), ...tupleRecords<[number, number, number, number, number]>(v)];
    } else if (k === "contour_kink_joins_out") {
      // v426kinkfinish: outward kink-join records concatenate
      // (per outline), like contour_kink_joins.
      e0.contour_kink_joins_out = [...tupleRecords<[number, number, number]>(e0.contour_kink_joins_out), ...tupleRecords<[number, number, number]>(v)];
    } else if (k === "tip_arcs") {
      // v426hairpintipouter: merged tip-arc records
      // concatenate (per outline), like contour_arcs — the
      // estimator sums the add-back per arc on the merged
      // shrink contour.
      e0.tip_arcs = [...tupleRecords<[number, number]>(e0.tip_arcs), ...tupleRecords<[number, number]>(v)];
    } else if (k === "contour_arc_bites") {
      // v426arcbitemouth: bite neighbour records concatenate
      // (per outline), like contour_kink_joins_out.
      // Array-only concat (verifier §5): a hostile non-array
      // side contributes nothing instead of throwing on spread.
      e0.contour_arc_bites = [
        ...(Array.isArray(e0.contour_arc_bites) ? e0.contour_arc_bites : []),
        ...(Array.isArray(v) ? (v as [number, number, number, number, number, number, number][]) : []),
      ];
    } else if (k === "contour_arc_bite_chains") {
      // v426twobiteshared: bite-chain records concatenate
      // (per outline), like contour_kink_joins_out.
      // Array-only concat: a hostile non-array side
      // contributes nothing instead of throwing on spread.
      e0.contour_arc_bite_chains = [
        ...(Array.isArray(e0.contour_arc_bite_chains) ? e0.contour_arc_bite_chains : []),
        ...(Array.isArray(v) ? (v as number[][]) : []),
      ];
    } else if (k === "contour_arc_bite_both") {
      // v426arcneighbourbite: arc-both bite records
      // concatenate (per outline), array-only on both
      // sides — a hostile non-array side contributes
      // nothing and never throws.
      const cur = Array.isArray(e0.contour_arc_bite_both)
        ? e0.contour_arc_bite_both
        : [];
      const inc = Array.isArray(v)
        ? (v as [number, number, number, number, number][])
        : [];
      e0.contour_arc_bite_both = [...cur, ...inc];
    } else if (k === "contour_arc_hooks") {
      // v426hookneighbourwall: hook neighbour records
      // concatenate (per outline), like contour_kink_joins_out.
      e0.contour_arc_hooks = [...tupleRecords<[number, number, number, number, number, number, number, number]>(e0.contour_arc_hooks), ...tupleRecords<[number, number, number, number, number, number, number, number]>(v)];
    } else if (k === "contour_arc_mouths") {
      // v426mouthclosedbite: mouth-closed records concatenate
      // (per outline), like contour_kink_joins_out. Array-only
      // on both sides: a hostile non-array value contributes
      // nothing and never throws (arcbitemouth §5 class).
      const cur = Array.isArray(e0.contour_arc_mouths) ? e0.contour_arc_mouths : [];
      const inc = Array.isArray(v) ? (v as [number, number, number][]) : [];
      e0.contour_arc_mouths = [...cur, ...inc];
    } else if (k === "island_count") {
      // V4.24 slice 3: island counts add (per pocket), like V3
      // (step_to_vcarve.py est merge) — a merged layer with any
      // island is not a plain pocket, so the kept-ring sum must
      // not apply to it. Without this case the merge silently
      // dropped the field and a merged island pocket lost its
      // estimator guard (estPocket reads island_count ?? 0).
      (e0 as Record<string, number>)[k] = ((e0[k] as number) ?? 0) + ((v as number) ?? 0);
    } else if (k === "corner_angles_deg") {
      // V4.24: corner angles concatenate (per pocket),
      // like V3 (step_to_vcarve.py est merge) — a side
      // without the field leaves the merged list unknown
      // (the key is dropped) and the estimator falls back
      // to factor 1.0. Without this case the merge
      // silently drops the field and every merged pocket
      // loses its factor.
      const cur = e0[k] as number[] | undefined;
      if (Array.isArray(cur) && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...cur, ...(v as number[])];
      } else if (cur === undefined && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...(v as number[])];
      } else if (!Array.isArray(cur)) {
        delete (e0 as Record<string, unknown>)[k];
      }
    } else if (k === "loops") {
      // V4.24 Finding-6 start_mm: per-loop records
      // concatenate (per through-cut wire), like V3
      // (step_to_vcarve.py est merge: e0.setdefault
      // ("loops", []).extend(v)) — a merged through-cut
      // layer's list is the union of its wires' records, in
      // wire order. A side without the field leaves the
      // merged list unknown (the key is dropped) and the
      // estimator falls back to the nominal approach.
      // Without this case the merge silently drops the
      // field and every merged through-cut loses its starts.
      const cur = e0[k] as ThroughCutLoopRecord[] | undefined;
      if (Array.isArray(cur) && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...cur, ...(v as ThroughCutLoopRecord[])];
      } else if (cur === undefined && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...(v as ThroughCutLoopRecord[])];
      } else if (!Array.isArray(cur)) {
        delete (e0 as Record<string, unknown>)[k];
      }
    } else if (k === "edge_ys_mm") {
      // V4.16 facing-edgeYs: horizontal-edge Ys concatenate
      // (per profile outline), like corner_angles_deg — a
      // merged profile layer's list is the union of its
      // outlines' edge Ys. A duplicate Y is harmless: the
      // estimator's near-line gate suppresses the second copy
      // (the first copy's inset is already in its line set).
      // A side without the field leaves the merged list
      // unknown (the key is dropped) and the estimator falls
      // back to the grid+boundary lines only.
      const cur = e0[k] as number[] | undefined;
      if (Array.isArray(cur) && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...cur, ...(v as number[])];
      } else if (cur === undefined && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...(v as number[])];
      } else if (!Array.isArray(cur)) {
        delete (e0 as Record<string, unknown>)[k];
      }
    } else if (k === "facing_outlines_mm") {
      // V4.26 facingexitchord: outlines concatenate (per
      // profile outline), like loops — a merged facing
      // layer's list is the union of its outlines in order,
      // and E3's raster replication runs outer by outer. A
      // side without the field leaves the merged set unknown
      // (the key is dropped) and E3 falls back to the
      // chord/parity price. Order contract
      // (v426facingmergedorder): concatenation order must
      // stay the DXF segment-block order addLayer pushes in
      // the same call — E3 prices entry/exit by outline
      // order against the generator's assemble order.
      const cur = e0[k] as FacingSegTuple[][] | undefined;
      if (Array.isArray(cur) && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [...cur, ...(v as FacingSegTuple[][])];
      } else {
        delete (e0 as Record<string, unknown>)[k];
      }
    } else if (k === "loop_outlines") {
      // v426tabbedlobesplit: per-wire entries concatenate
      // positionally against loop_count. A side without
      // the field is unpinched wire(s) — pad nulls by its
      // wire count (e0.loop_count is the pre-merge count;
      // the incoming est is one wire unless it carries
      // its own loop_count). An unknown wire count drops
      // the field: a positional list of unknown length
      // would misattribute lobes to wires.
      const cur = e0.loop_outlines;
      const curList = Array.isArray(cur)
        ? cur
        : e0.loop_count !== undefined
          ? Array.from({ length: e0.loop_count }, () => null)
          : null;
      if (curList !== null && Array.isArray(v)) {
        e0.loop_outlines = [...curList, ...(v as (OutlineSegRecord[] | null)[])];
      } else {
        delete e0.loop_outlines;
      }
    } else if (k === "outline_segs") {
      // v426outlinethread: outline loops concatenate (per
      // profile outline), like loops — but ONLY when both
      // sides carry the field. Unlike loops, a one-sided
      // list is an incomplete union: pricing the lead-in cap
      // against part of a neighbour would under-cap, so a
      // missing side drops the field and the planner prices
      // the full ramp (the incoming-missing side is handled
      // after the loop, below).
      const cur = e0.outline_segs;
      if (Array.isArray(cur) && Array.isArray(v)) {
        e0.outline_segs = [...cur, ...(v as OutlineSegRecord[][])];
      } else {
        delete e0.outline_segs;
      }
    } else if (k === "profile_anchors") {
      // v426outlinemultiloopcap: per-contour anchors
      // concatenate (per profile outline), like outline_segs
      // — ONLY when both sides carry the field. A one-sided
      // list cannot price every contour's cap, so a missing
      // side drops the field and the planner prices the full
      // ramp (the incoming-missing side is handled after the
      // loop, below).
      const cur = e0.profile_anchors;
      if (Array.isArray(cur) && Array.isArray(v)) {
        e0.profile_anchors = [
          ...cur,
          ...(v as [number, number, number, number][]),
        ];
      } else {
        delete e0.profile_anchors;
      }
    } else if (k === "entry_mm") {
      // v426mergedanchorexact: the explicit entry is the
      // FIRST side's (it flies first) — keep e0's, and never
      // copy an incoming entry onto an anchorless first side
      // as if it were the merged entry.
      continue;
    } else if (k === "exit_mm") {
      // v426mergedanchorexact: the explicit exit folds to
      // the incoming (last) side's exit, completing the
      // first-entry/last-exit pair entryExit prices. Only
      // onto a finite first-side entry and from a finite
      // incoming exit. v426windingtombstone: a hostile
      // incoming exit (or an anchorless first side) deletes
      // exit_mm — keeping the first side's pair priced it
      // as the merged exit, spacing-unbounded, and no
      // post-hoc completion exists for entry/exit. A later
      // proven exit refills as the true last exit.
      const finitePair = (p: unknown): p is [number, number] =>
        Array.isArray(p) && p.length === 2 &&
        Number.isFinite(p[0]) && Number.isFinite(p[1]);
      if (finitePair(e0.entry_mm) && finitePair(v)) {
        e0.exit_mm = [v[0], v[1]];
      } else {
        delete e0.exit_mm;
      }
    } else if (k === "islands" || k === "child_outers") {
      // v426mergedanchorexact: per-island / per-child records
      // concatenate (per pocket), mirroring classify's
      // post-hoc accumulation — island_count already sums,
      // so a first-side-only list mismatched the count and
      // refused the island model. Production pocket merges
      // never see these keys on the incoming est (post-hoc
      // accumulation owns them), so no double count.
      // v426windingtombstone: a tombstoned field (hostile/
      // incomplete side, computed above) stays null — the
      // proven side's list is a subset, never the union.
      const tombstoned =
        k === "islands" ? islandsTombstone : childTombstone;
      const cur = e0[k];
      if (!tombstoned && Array.isArray(v)) {
        (e0 as Record<string, unknown>)[k] = [
          ...(Array.isArray(cur) ? cur : []),
          ...(v as unknown[]),
        ];
      }
    } else if (k === "winding_ccw") {
      // v426mergedanchorexact: classify's post-hoc rule —
      // copy when absent, agreeing sides stand.
      // v426windingtombstone: disagreement or a hostile
      // side tombstones to null (computed above) instead
      // of deleting — deletion let a later side resurrect
      // a winding the merged loops do not share.
      if (!windingTombstone && typeof v === "boolean") {
        if (e0.winding_ccw === undefined) e0.winding_ccw = v;
      }
    } else if (k === "start_mm") {
      // v426startmmresurrect: folded above, before the
      // loop (pocket-semantics tombstone/copy; profile/
      // facing first anchor stands). The incoming value
      // never copies here — an absent-first profile/
      // facing anchor stays absent.
      continue;
    }
  }
  if (incoming.outline_segs === undefined) delete e0.outline_segs;
  // v426tabbedlobesplit: an incoming wire without the
  // field is unpinched — pad its null(s) so the merged
  // list stays positional against loop_count.
  if (incoming.loop_outlines === undefined && e0.loop_outlines !== undefined) {
    const n = incoming.loop_count ?? 1;
    e0.loop_outlines = [
      ...e0.loop_outlines,
      ...Array.from({ length: n }, () => null),
    ];
  }
  if (incoming.profile_anchors === undefined) delete e0.profile_anchors;
  // v426descriptorsanitize: two plausible sides can sum past
  // the descriptor caps — bound the merged sums too.
  sanitizeMergedSums(e0);
  if (incoming.contour_inward_max_mm === undefined) {
    delete e0.contour_inward_max_mm;
  }
  // v426windingtombstone: an incoming side without an
  // exit makes the merged exit unknown — delete rather
  // than keep the first side's pair as the merged exit
  // (the per-key loop only sees incoming keys).
  if (incoming.exit_mm === undefined) delete e0.exit_mm;
}

/** Narrowest CUTTABLE passage of a pocket outline (mm), from
 * pairs of parallel straight edges facing each other across
 * the interior (B24 kookabus fix, step_to_vcarve.py
 * _pocket_narrowest_gap): the bbox's smaller dimension misses
 * a narrow tab in the outline — the Kookabus P03 D35.00 pocket
 * is 6 x 3.5 mm by bbox, but a 1.5 mm tab hangs off its bottom
 * edge, and the planner assigned the 1.59 mm tool (it fits the
 * 3.5 mm bbox width) whose offset pinches off at the tab, so
 * the generator emits zero rings and the toolpaths fail
 * validation. The gap is the perpendicular distance between
 * two parallel line segments whose projections overlap and
 * whose overlap midpoint lies inside the outline (the facing
 * test — two edges on the same side have their midpoint
 * outside). Arc-bounded necks count too (v426arcneckpinch):
 * arc-arc / arc-line closest pairs with both feet interior to
 * their segs (hourglass notch walls, a notch to the opposite
 * wall, concentric ring walls), and reflex-vertex chords
 * (overlapping discs meet at reflex corners; the neck is the
 * chord between them, or from a reflex corner to the facing
 * arc). Every arc candidate's chord must lie inside the
 * outline, and a reflex chord must leave the vertex inside
 * its interior wedge — a notch-mouth chord does neither. A
 * lone circle still reports null (its bbox width already is
 * the diameter), and a neck at/above the bbox min dimension
 * needs no record: a two-lobe split at wallOff d needs
 * neck < 2d with a surviving lobe disc 2d <= bbox min, so a
 * splitting neck is always below the bbox min.
 * Parallel means within 1 deg — a genuine tab is exactly
 * parallel, and a faceted curve's neighbouring chords differ
 * by more. A gap narrower than the smallest standard tool can
 * cut is NOT a passage: the smallest endmill is 0.50 mm and
 * the planner's relative overcut cap is 0.25 x the gap, so a
 * tool cuts a gap g only if (d-g)/2 <= 0.25*g, i.e. g >= d/1.5
 * = 1/3 mm — a narrower gap is a notch the generator fills
 * (the Kookabus D0.60 comb teeth are 0.329 mm, below 1/3,
 * and the base cuts that pocket fine), not a tab the tool
 * must enter. Such gaps are skipped, so the helper returns
 * null when no cuttable gap exists. Returns null when no
 * facing parallel pair exists.
 *
 * Spline/ellipse walls (v426splineneckpinch, arcneckpinch
 * §4.2): those edges arrive as "poly" segs (25-point densified
 * chords, edgeSegments) — no line pair, and chords differing
 * by > 1 deg miss the parallel test, so a spline-necked wire
 * recorded the bbox width or null. Poly-involved candidates
 * are therefore measured as boundary separation: the closest
 * approach of a poly chord to another boundary piece (line,
 * poly chord, or arc/circle sampled every 2 deg like
 * islandWallGapMm), under the same cuttable thresholds and
 * only below the bbox min dimension (a neck at/above it is
 * already priced by the bbox fold — the arcneckpinch vacuous
 * clause). Two guards keep a local WIDTH from inventing a
 * neck: the chord midpoint must clear the whole boundary by
 * ~gap/2 (a chord across an ellipse tip / tab corner sits
 * next to other boundary), and the separation must be a
 * local minimum along the outline (neighbouring piece pairs
 * no closer — an ellipse's off-centre width and the widening
 * just past an uncuttable < 1/3 mm pinch both shrink toward
 * a tip/centre, a true neck grows both ways). Pure line/arc
 * outlines never enter this path, so their records are
 * unmoved; hostile poly values (non-finite, duplicate,
 * huge) are dropped piece by piece and invent nothing.
 * v426splineneckpoly is the decision pin for the duplicate
 * priming of this form, not a second mechanism; its seam
 * invariants are pinned in spline_neck_poly_decision.test.ts. */
export function pocketNarrowestGap(segs: ClassSeg[], poly: Pt[]): number | null {
  if (!poly.length) return null;
  const lines: [Pt, Pt][] = [];
  for (const s of segs) {
    if (s.kind !== "line") continue;
    if (Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-9) continue;
    lines.push([s.p1, s.p2]);
  }
  let best: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const [a, b] = lines[i]!;
    let ux = b.x - a.x;
    let uy = b.y - a.y;
    const lu = Math.hypot(ux, uy);
    ux /= lu;
    uy /= lu;
    for (let j = i + 1; j < lines.length; j++) {
      const [c, d] = lines[j]!;
      if ((a.x === c.x && a.y === c.y) || (a.x === d.x && a.y === d.y) || (b.x === c.x && b.y === c.y) || (b.x === d.x && b.y === d.y)) {
        continue; // adjacent (share an endpoint)
      }
      let vx = d.x - c.x;
      let vy = d.y - c.y;
      const lv = Math.hypot(vx, vy);
      vx /= lv;
      vy /= lv;
      if (Math.abs(ux * vy - uy * vx) > Math.sin((1.0 * Math.PI) / 180)) continue; // not parallel
      const gap = Math.abs((c.x - a.x) * uy - (c.y - a.y) * ux);
      if (gap <= 0.1) continue; // collinear / touching, not a gap
      if (gap < 0.5 / 1.5) continue; // uncuttable by any standard tool: a notch, not a passage
      const t2 = [(c.x - a.x) * ux + (c.y - a.y) * uy, (d.x - a.x) * ux + (d.y - a.y) * uy].sort((x, y) => x - y);
      const lo = Math.max(0.0, t2[0]!);
      const hi = Math.min(lu, t2[1]!);
      if (hi - lo <= 0.1) continue; // projections barely meet, not facing
      const tm = 0.5 * (lo + hi);
      let nx = -uy;
      let ny = ux;
      if ((c.x - a.x) * nx + (c.y - a.y) * ny < 0) {
        nx = -nx;
        ny = -ny;
      }
      const mx = a.x + ux * tm + nx * (gap / 2);
      const my = a.y + uy * tm + ny * (gap / 2);
      if (!pointInPolygon(mx, my, poly)) continue;
      if (best === null || gap < best) best = gap;
    }
  }
  // Arc-bounded necks (v426arcneckpinch). Same cuttable
  // thresholds as the line form; hostile arc values (NaN /
  // negative / infinite radius) are skipped, never priced.
  type ArcSeg = { c: Pt; r: number; a0: number; sweep: number; idx: number };
  const arcs: ArcSeg[] = [];
  segs.forEach((s, idx) => {
    if (s.kind !== "arc") return;
    if (!Number.isFinite(s.c.x) || !Number.isFinite(s.c.y) || !Number.isFinite(s.r) || s.r <= 1e-9) return;
    if (!Number.isFinite(s.a0) || !Number.isFinite(s.a1)) return;
    const sweep = pyMod(s.a1 - s.a0, 360) || 360;
    if (sweep >= 360 - 1e-9) return; // full circle: bbox width is the diameter
    arcs.push({ c: s.c, r: s.r, a0: s.a0, sweep, idx });
  });
  const inSweep = (arc: ArcSeg, angDeg: number): boolean => {
    const rel = pyMod(angDeg - arc.a0, 360);
    return rel > 1e-7 && rel < arc.sweep - 1e-7; // feet interior, not endpoints
  };
  const consider = (p: Pt, q: Pt): void => {
    const gap = Math.hypot(q.x - p.x, q.y - p.y);
    if (!Number.isFinite(gap) || gap <= 0.1 || gap < 0.5 / 1.5) return;
    if (best !== null && gap >= best) return;
    for (let k = 1; k < 8; k++) {
      const t = k / 8;
      const x = p.x + (q.x - p.x) * t;
      const y = p.y + (q.y - p.y) * t;
      if (!pointInPolygon(x, y, poly) || distToPolyBoundary(x, y, poly) <= 1e-7) return;
    }
    best = gap;
  };
  // Arc-arc closest pairs (feet on the centre line, or radial
  // feet at a shared angle for concentric walls).
  for (let i = 0; i < arcs.length; i++) {
    for (let j = i + 1; j < arcs.length; j++) {
      const A = arcs[i]!;
      const B = arcs[j]!;
      const dcx = B.c.x - A.c.x;
      const dcy = B.c.y - A.c.y;
      const dc = Math.hypot(dcx, dcy);
      if (dc <= 1e-9) {
        if (Math.abs(A.r - B.r) <= 0.1) continue;
        const crit = [A.a0, A.a0 + A.sweep, B.a0, B.a0 + B.sweep]
          .map((a) => pyMod(a, 360))
          .sort((x, y) => x - y);
        for (let k = 0; k < crit.length; k++) {
          const lo = crit[k]!;
          const hi = crit[(k + 1) % crit.length]! + (k + 1 === crit.length ? 360 : 0);
          if (hi - lo <= 1e-9) continue;
          const ang = (lo + hi) / 2;
          if (!inSweep(A, ang) || !inSweep(B, ang)) continue;
          const rad = (ang * Math.PI) / 180;
          consider(
            { x: A.c.x + A.r * Math.cos(rad), y: A.c.y + A.r * Math.sin(rad) },
            { x: B.c.x + B.r * Math.cos(rad), y: B.c.y + B.r * Math.sin(rad) },
          );
        }
        continue;
      }
      const ux = dcx / dc;
      const uy = dcy / dc;
      for (const sa of [1, -1]) {
        for (const sb of [1, -1]) {
          const angA = (Math.atan2(sa * uy, sa * ux) * 180) / Math.PI;
          const angB = (Math.atan2(sb * uy, sb * ux) * 180) / Math.PI;
          if (!inSweep(A, angA) || !inSweep(B, angB)) continue;
          consider(
            { x: A.c.x + sa * A.r * ux, y: A.c.y + sa * A.r * uy },
            { x: B.c.x + sb * B.r * ux, y: B.c.y + sb * B.r * uy },
          );
        }
      }
    }
  }
  // Arc-line closest pairs (foot of the centre on the line,
  // arc foot toward / away from the line).
  const lineSegs: { a: Pt; b: Pt; idx: number }[] = [];
  segs.forEach((s, idx) => {
    if (s.kind !== "line") return;
    if (!Number.isFinite(s.p1.x) || !Number.isFinite(s.p1.y) || !Number.isFinite(s.p2.x) || !Number.isFinite(s.p2.y)) return;
    if (Math.hypot(s.p2.x - s.p1.x, s.p2.y - s.p1.y) <= 1e-9) return;
    lineSegs.push({ a: s.p1, b: s.p2, idx });
  });
  for (const arc of arcs) {
    for (const ln of lineSegs) {
      const vx = ln.b.x - ln.a.x;
      const vy = ln.b.y - ln.a.y;
      const lu = Math.hypot(vx, vy);
      const ux = vx / lu;
      const uy = vy / lu;
      const nx = -uy;
      const ny = ux;
      const h = (arc.c.x - ln.a.x) * nx + (arc.c.y - ln.a.y) * ny;
      const fx = arc.c.x - h * nx;
      const fy = arc.c.y - h * ny;
      const t = (fx - ln.a.x) * ux + (fy - ln.a.y) * uy;
      if (t <= 1e-7 || t >= lu - 1e-7) continue; // foot interior to the line
      for (const sgn of [1, -1]) {
        const ang = (Math.atan2(sgn * ny, sgn * nx) * 180) / Math.PI;
        if (!inSweep(arc, ang)) continue;
        consider({ x: arc.c.x + sgn * arc.r * nx, y: arc.c.y + sgn * arc.r * ny }, { x: fx, y: fy });
      }
    }
  }
  // Reflex vertices: junctions between consecutive segs (array
  // order is traversal order) whose interior angle exceeds
  // 180 deg. The chord must leave inside the interior wedge.
  const ccw = polySignedArea(poly) > 0;
  type Vertex = { p: Pt; prev: number; next: number; arcIncident: boolean; wedge: (q: Pt) => boolean };
  const vertices: Vertex[] = [];
  const rayInto = (s: ClassSeg, v: Pt): Pt | null => {
    if (s.kind === "line") {
      const other = Math.hypot(s.p1.x - v.x, s.p1.y - v.y) <= Math.hypot(s.p2.x - v.x, s.p2.y - v.y) ? s.p2 : s.p1;
      const dx = other.x - v.x;
      const dy = other.y - v.y;
      const m = Math.hypot(dx, dy);
      return m > 1e-9 && Number.isFinite(m) ? { x: dx / m, y: dy / m } : null;
    }
    if (s.kind === "arc") {
      if (!Number.isFinite(s.c.x) || !Number.isFinite(s.c.y) || !Number.isFinite(s.r) || s.r <= 1e-9) return null;
      const e0 = { x: s.c.x + s.r * Math.cos((s.a0 * Math.PI) / 180), y: s.c.y + s.r * Math.sin((s.a0 * Math.PI) / 180) };
      const atStart = Math.hypot(e0.x - v.x, e0.y - v.y) <= 1e-6 * Math.max(1, s.r);
      const alpha = ((atStart ? s.a0 : s.a1) * Math.PI) / 180;
      // Into the arc: CCW tangent at a0, CW tangent at a1.
      return atStart
        ? { x: -Math.sin(alpha), y: Math.cos(alpha) }
        : { x: Math.sin(alpha), y: -Math.cos(alpha) };
    }
    if (s.kind === "poly" && s.pts.length >= 2) {
      const first = s.pts[0]!;
      const atFirst = Math.hypot(first.x - v.x, first.y - v.y) <= Math.hypot(s.pts[s.pts.length - 1]!.x - v.x, s.pts[s.pts.length - 1]!.y - v.y);
      const other = atFirst ? s.pts[1]! : s.pts[s.pts.length - 2]!;
      const dx = other.x - v.x;
      const dy = other.y - v.y;
      const m = Math.hypot(dx, dy);
      return m > 1e-9 && Number.isFinite(m) ? { x: dx / m, y: dy / m } : null;
    }
    return null;
  };
  for (let i = 0; i < segs.length; i++) {
    const prev = segs[i]!;
    const next = segs[(i + 1) % segs.length]!;
    if (prev.kind === "circle" || next.kind === "circle") continue;
    const prevEnds = segEnds(prev);
    const nextEnds = segEnds(next);
    // A two-seg wire shares BOTH endpoints at each junction
    // (overlapping discs): try every matching endpoint and
    // let the reflex test keep the true vertex of each
    // junction (the wrong pairing reads convex).
    const vs: Pt[] = [];
    for (const pe of prevEnds) {
      for (const ne of nextEnds) {
        if (Number.isFinite(pe.x) && Number.isFinite(pe.y) && Math.hypot(pe.x - ne.x, pe.y - ne.y) <= 1e-6) vs.push(pe);
      }
    }
    for (const v of vs) {
    const rayA = rayInto(prev, v); // back along the incoming seg
    const rayB = rayInto(next, v); // out along the next seg
    if (rayA === null || rayB === null) continue;
    const phi = Math.atan2(-rayA.x * rayB.y + rayA.y * rayB.x, -rayA.x * rayB.x - rayA.y * rayB.y);
    let interior = ccw ? Math.PI - phi : Math.PI + phi;
    interior = pyMod(interior, 2 * Math.PI);
    if (interior <= Math.PI + (5 * Math.PI) / 180) continue; // convex / tangent
    const angB = Math.atan2(rayB.y, rayB.x);
    const vertex: Vertex = {
      p: v,
      prev: i,
      next: (i + 1) % segs.length,
      arcIncident: prev.kind === "arc" || next.kind === "arc",
      wedge: (q: Pt): boolean => {
        const ang = Math.atan2(q.y - v!.y, q.x - v!.x);
        const rel = ccw ? pyMod(ang - angB, 2 * Math.PI) : pyMod(angB - ang, 2 * Math.PI);
        const margin = Math.PI / 180;
        return rel > margin && rel < interior - margin;
      },
    };
    vertices.push(vertex);
    }
  }
  // Reflex-reflex chords (both arc-incident: the discs form).
  for (let i = 0; i < vertices.length; i++) {
    for (let j = i + 1; j < vertices.length; j++) {
      const A = vertices[i]!;
      const B = vertices[j]!;
      if (!A.arcIncident || !B.arcIncident) continue;
      if (!A.wedge(B.p) || !B.wedge(A.p)) continue;
      consider(A.p, B.p);
    }
  }
  // Reflex vertex to facing arc / line (arc-involved only, so
  // pure-line outlines keep the parallel-pair form exactly).
  for (const vertex of vertices) {
    for (const arc of arcs) {
      if (arc.idx === vertex.prev || arc.idx === vertex.next) continue;
      const dx = vertex.p.x - arc.c.x;
      const dy = vertex.p.y - arc.c.y;
      const m = Math.hypot(dx, dy);
      if (m <= 1e-9) continue;
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      if (!inSweep(arc, ang)) continue;
      const q = { x: arc.c.x + (arc.r * dx) / m, y: arc.c.y + (arc.r * dy) / m };
      if (!vertex.wedge(q)) continue;
      consider(vertex.p, q);
    }
    if (!vertex.arcIncident) continue;
    for (const ln of lineSegs) {
      if (ln.idx === vertex.prev || ln.idx === vertex.next) continue;
      const vx = ln.b.x - ln.a.x;
      const vy = ln.b.y - ln.a.y;
      const lu2 = vx * vx + vy * vy;
      const t = ((vertex.p.x - ln.a.x) * vx + (vertex.p.y - ln.a.y) * vy) / lu2;
      if (t <= 1e-7 || t >= 1 - 1e-7) continue;
      const q = { x: ln.a.x + t * vx, y: ln.a.y + t * vy };
      if (!vertex.wedge(q)) continue;
      consider(vertex.p, q);
    }
  }
  // Spline/ellipse (poly) neck candidates — see the doc above.
  // Pieces in outline (seg) order; neighbour pairs in this
  // order are the local-minimum test's along-outline steps.
  type Piece = { a: Pt; b: Pt; poly: boolean; seg: number; idx: number; closed: boolean; n: number };
  // Bounded cost: the pair scan is O(pieces^2), so a wire with
  // many spline/arc edges merges consecutive poly chords (and
  // coarsens arc sampling) by a common factor keeping pieces
  // ~<= 640. Typical wires (a few spline edges, 24 chords
  // each) run unmerged and exact on the densified chain; a
  // merged wire's neck error is bounded by the merged spans'
  // sagittae, stated in the battery log.
  let rawPieces = 0;
  for (const s of segs) {
    if (s.kind === "line") rawPieces += 1;
    else if (s.kind === "poly") rawPieces += Math.max(0, s.pts.length - 1);
    else if (s.kind === "arc") rawPieces += Math.ceil((pyMod(s.a1 - s.a0, 360) || 360) / 2);
    else rawPieces += 180;
  }
  const merge = Math.max(1, Math.ceil(rawPieces / 640));
  const pieces: Piece[] = [];
  let hasPoly = false;
  segs.forEach((s, si) => {
    if (s.kind === "line") {
      pieces.push({ a: s.p1, b: s.p2, poly: false, seg: si, idx: 0, closed: false, n: 1 });
    } else if (s.kind === "poly") {
      hasPoly = true;
      const closed =
        s.pts.length > 2 &&
        Math.hypot(s.pts[0]!.x - s.pts[s.pts.length - 1]!.x, s.pts[0]!.y - s.pts[s.pts.length - 1]!.y) <= 1e-9;
      const starts: number[] = [];
      for (let i = 0; i + 1 < s.pts.length; i += merge) starts.push(i);
      starts.forEach((i, k) => {
        const j = Math.min(i + merge, s.pts.length - 1);
        pieces.push({ a: s.pts[i]!, b: s.pts[j]!, poly: true, seg: si, idx: k, closed, n: starts.length });
      });
    } else if (s.kind === "arc" || s.kind === "circle") {
      if (![s.c.x, s.c.y, s.r].every(Number.isFinite) || s.r <= 0) return;
      const sweep = s.kind === "circle" ? 360 : pyMod(s.a1 - s.a0, 360) || 360;
      const a0 = s.kind === "circle" ? 0 : s.a0;
      if (!Number.isFinite(sweep) || !Number.isFinite(a0)) return;
      const steps = Math.max(1, Math.ceil(sweep / 2 / merge));
      let prev: Pt | null = null;
      for (let i = 0; i <= steps; i++) {
        const a = ((a0 + (sweep * i) / steps) * Math.PI) / 180;
        const p = { x: s.c.x + s.r * Math.cos(a), y: s.c.y + s.r * Math.sin(a) };
        if (prev) pieces.push({ a: prev, b: p, poly: false, seg: si, idx: i - 1, closed: false, n: steps });
        prev = p;
      }
    }
  });
  if (!hasPoly) return reflexLineNeckGap(segs, poly, best); // arrowheadneck pure-line form
  const pcs = pieces.filter(
    (p) =>
      [p.a.x, p.a.y, p.b.x, p.b.y].every(Number.isFinite) &&
      Math.hypot(p.b.x - p.a.x, p.b.y - p.a.y) > 1e-9,
  );
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const bboxMin = Math.min(maxX - minX, maxY - minY);
  if (!Number.isFinite(bboxMin) || bboxMin <= 0) return best;
  // Allocation-free segment distance (the pair scan is
  // O(pieces^2); a poly edge is 24 chords and arcs sample at
  // 2 deg, so a many-spline wire carries ~10^3 pieces).
  const ptSegD2 = (px: number, py: number, a: Pt, b: Pt): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((px - a.x) * dx + (py - a.y) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = px - (a.x + t * dx);
    const ey = py - (a.y + t * dy);
    return ex * ex + ey * ey;
  };
  const segSeg = (p1: Pt, p2: Pt, p3: Pt, p4: Pt, out: { d: number; f1: Pt; f2: Pt }): number => {
    // Crossing pieces touch: separation 0, never a passage.
    const o1 = (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
    const o2 = (p2.x - p1.x) * (p4.y - p1.y) - (p2.y - p1.y) * (p4.x - p1.x);
    const o3 = (p4.x - p3.x) * (p1.y - p3.y) - (p4.y - p3.y) * (p1.x - p3.x);
    const o4 = (p4.x - p3.x) * (p2.y - p3.y) - (p4.y - p3.y) * (p2.x - p3.x);
    if (o1 * o2 < 0 && o3 * o4 < 0) {
      out.d = 0;
      out.f1 = p1;
      out.f2 = p3;
      return 0;
    }
    let best2 = Infinity;
    // Endpoint-to-segment candidates; feet recorded only for
    // the winner (recomputed below from the winning endpoint).
    let win = 0;
    const d0 = ptSegD2(p1.x, p1.y, p3, p4);
    if (d0 < best2) { best2 = d0; win = 0; }
    const d1 = ptSegD2(p2.x, p2.y, p3, p4);
    if (d1 < best2) { best2 = d1; win = 1; }
    const d2 = ptSegD2(p3.x, p3.y, p1, p2);
    if (d2 < best2) { best2 = d2; win = 2; }
    const d3 = ptSegD2(p4.x, p4.y, p1, p2);
    if (d3 < best2) { best2 = d3; win = 3; }
    out.d = Math.sqrt(best2);
    const foot = (p: Pt, a: Pt, b: Pt): Pt => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      return { x: a.x + t * dx, y: a.y + t * dy };
    };
    if (win === 0) { out.f1 = p1; out.f2 = foot(p1, p3, p4); }
    else if (win === 1) { out.f1 = p2; out.f2 = foot(p2, p3, p4); }
    else if (win === 2) { out.f1 = foot(p3, p1, p2); out.f2 = p3; }
    else { out.f1 = foot(p4, p1, p2); out.f2 = p4; }
    return out.d;
  };
  const scratch = { d: 0, f1: { x: 0, y: 0 }, f2: { x: 0, y: 0 } };
  const n = pcs.length;
  for (let i = 0; i < n; i++) {
    const A = pcs[i]!;
    for (let j = i + 1; j < n; j++) {
      const B = pcs[j]!;
      if (!A.poly && !B.poly) continue;
      const cap = Math.min(best ?? bboxMin, bboxMin);
      // Piece-bbox prefilter: pairs farther apart than the cap
      // cannot beat it (bounds the O(pieces^2) scan's inner work;
      // a poly edge is 24 chords, arcs sample at 2 deg).
      const dxBox = Math.max(
        Math.min(A.a.x, A.b.x) - Math.max(B.a.x, B.b.x),
        Math.min(B.a.x, B.b.x) - Math.max(A.a.x, A.b.x),
        0,
      );
      const dyBox = Math.max(
        Math.min(A.a.y, A.b.y) - Math.max(B.a.y, B.b.y),
        Math.min(B.a.y, B.b.y) - Math.max(A.a.y, A.b.y),
        0,
      );
      if (Math.hypot(dxBox, dyBox) >= cap) continue;
      // Same local boundary stretch, not facing walls: pieces
      // within 2 steps along the outline (cyclically), and
      // same-chain chords within 2 (a closed spline's wrap).
      if (Math.min(j - i, n - (j - i)) <= 2) continue;
      if (A.seg === B.seg && A.poly && B.poly) {
        let dd = Math.abs(A.idx - B.idx);
        if (A.closed) dd = Math.min(dd, A.n - dd);
        if (dd <= 2) continue;
      }
      if ([A.a, A.b].some((p) => [B.a, B.b].some((q) => p.x === q.x && p.y === q.y))) {
        continue; // adjacent (share an endpoint)
      }
      const d = segSeg(A.a, A.b, B.a, B.b, scratch);
      const f1 = scratch.f1;
      const f2 = scratch.f2;
      if (d <= 0.1 || d < 0.5 / 1.5 || d >= cap) continue;
      // Local minimum along the outline first (cheap, rejects
      // most pairs): no neighbouring piece pair is closer
      // (ellipse width / uncuttable widening shrink toward the
      // tip/centre and fail here).
      let localMin = true;
      // Near-exact: a shallow uncuttable pinch's widening
      // candidate can sit within 0.01 of its closer neighbour
      // (kookabus comb: true 0.329, widening 0.333) — a loose
      // tol records the widening as a passage. The true
      // minimum pair is an exact local min by construction.
      const tol = 1e-9 + 0.0005 * d;
      for (const di of [-1, 0, 1]) {
        if (!localMin) break;
        for (const dj of [-1, 0, 1]) {
          if (di === 0 && dj === 0) continue;
          const A2 = pcs[(i + di + n) % n]!;
          const B2 = pcs[(j + dj + n) % n]!;
          if (A2 === B2) continue;
          if (segSeg(A2.a, A2.b, B2.a, B2.b, scratch) < d - tol) {
            localMin = false;
            break;
          }
        }
      }
      if (!localMin) continue;
      const mx = (f1.x + f2.x) / 2;
      const my = (f1.y + f2.y) / 2;
      if (!pointInPolygon(mx, my, poly)) continue;
      // Midpoint clearance, bbox-prefiltered: only a piece
      // within ~d/2 of the midpoint can violate it.
      const need = d / 2 - Math.max(0.02, 0.02 * d);
      let clear = true;
      for (const pc of pcs) {
        if (
          mx < Math.min(pc.a.x, pc.b.x) - need ||
          mx > Math.max(pc.a.x, pc.b.x) + need ||
          my < Math.min(pc.a.y, pc.b.y) - need ||
          my > Math.max(pc.a.y, pc.b.y) + need
        ) {
          continue;
        }
        if (ptSegD2(mx, my, pc.a, pc.b) < need * need) {
          clear = false;
          break;
        }
      }
      if (!clear) continue;
      let inside = true;
      for (const t of [0.25, 0.5, 0.75]) {
        if (!pointInPolygon(f1.x + (f2.x - f1.x) * t, f1.y + (f2.y - f1.y) * t, poly)) inside = false;
      }
      if (!inside) continue;
      best = d;
    }
  }
  // v426arrowheadneck: pure-line reflex necks (tapered
  // dumbbell, triangular-notch hourglass, arrowhead shaft)
  // have no parallel pair across the neck — the reflex
  // chords below measure them. Pure-line outlines only:
  // arc-incident reflex forms are arcneckpinch's, poly
  // (spline) forms splineneckpinch's, both byte-identical
  // here.
  return reflexLineNeckGap(segs, poly, best);
}

/** Narrowest passage of a PURE-LINE outline through a reflex
 * vertex (v426arrowheadneck, arcneckpinch §4.3): a reflex
 * corner facing a non-parallel wall — the mouth of a tapered
 * neck, a triangular notch tip, an arrowhead shaft junction
 * — is invisible to the parallel-pair scan above, so the
 * wire recorded its bbox-min width, emitted no loop_outlines
 * record, and priced even-split where the flown offset
 * splits into lobes at neck/2. Candidates, under the same
 * cuttable thresholds as the parallel form (gap > 0.1,
 * gap >= 1/3 — an uncuttable neck is a notch the generator
 * fills, skipped):
 * - reflex vertex to a non-incident wall, perpendicular foot
 *   strictly interior to the wall (an endpoint foot is the
 *   notch-width diagonal, not a passage);
 * - reflex vertex to reflex vertex (the neck mouth pair —
 *   tapered dumbbell, hourglass tips — whose perpendicular
 *   feet fall outside the neck walls).
 * Guards, each census-proven (battery log §0): interior
 * angle > 185 deg (near-collinear noise is not a mouth);
 * the chord leaves the vertex inside its interior wedge and
 * heads away from the exterior wedge (cos < -0.17 — a chord
 * at ~90 deg to the exterior bisector is a same-lobe
 * diagonal, e.g. shaft-mouth reflex to its own head wall,
 * understating the shaft); the exterior-bisector point just
 * outside the vertex is truly outside (spur/pinch vertices
 * invent no neck); the chord sampled at 1/4, 1/2, 3/4 lies
 * strictly inside the outline (a notch-mouth chord runs
 * along or outside the boundary and is rejected). Hostile
 * values (non-finite coords, zero-length segs, discontinuous
 * chaining, zero signed area) skip piece-wise — never invent
 * a gap. Only candidates beating the parallel best are
 * sampled, so cost stays O(reflex * walls). */
function reflexLineNeckGap(
  segs: ClassSeg[],
  poly: Pt[],
  best: number | null,
): number | null {
  const n = segs.length;
  if (n < 4 || !poly.length) return best;
  for (const s of segs) if (s.kind !== "line") return best;
  const area = polySignedArea(poly);
  if (!Number.isFinite(area) || Math.abs(area) <= 1e-12) return best;
  const sign = Math.sign(area);
  interface Reflex {
    idx: number;
    x: number;
    y: number;
    ux: number;
    uy: number;
    wx: number;
    wy: number;
    ex: number;
    ey: number;
  }
  const reflex: Reflex[] = [];
  for (let i = 0; i < n; i++) {
    const incoming = segs[i]!;
    const outgoing = segs[(i + 1) % n]!;
    if (incoming.kind !== "line" || outgoing.kind !== "line") continue;
    const prev = incoming.p1;
    const v = incoming.p2;
    const next = outgoing.p2;
    if (Math.hypot(outgoing.p1.x - v.x, outgoing.p1.y - v.y) > 1e-7) continue;
    if (![prev.x, prev.y, v.x, v.y, next.x, next.y].every(Number.isFinite)) {
      continue;
    }
    let ux = v.x - prev.x;
    let uy = v.y - prev.y;
    const lu = Math.hypot(ux, uy);
    if (lu <= 1e-9) continue;
    ux /= lu;
    uy /= lu;
    let wx = next.x - v.x;
    let wy = next.y - v.y;
    const lw = Math.hypot(wx, wy);
    if (lw <= 1e-9) continue;
    wx /= lw;
    wy /= lw;
    const turn = Math.atan2(ux * wy - uy * wx, ux * wx + uy * wy);
    const interior = 180 - (sign * turn * 180) / Math.PI;
    if (interior <= 185) continue;
    // Exterior wedge bisector = sum of the rays to prev/next.
    const ex = -ux + wx;
    const ey = -uy + wy;
    const el = Math.hypot(ex, ey);
    if (el <= 1e-12) continue;
    const eps = Math.min(lu, lw, 1) * 1e-4;
    if (pointInPolygon(v.x + (ex / el) * eps, v.y + (ey / el) * eps, poly)) {
      continue; // spur/pinch vertex: exterior point is inside
    }
    reflex.push({ idx: i, x: v.x, y: v.y, ux, uy, wx, wy, ex, ey });
  }
  if (!reflex.length) return best;
  const consider = (gap: number, ax: number, ay: number, bx: number, by: number) => {
    if (!Number.isFinite(gap) || gap <= 0.1 || gap < 0.5 / 1.5) return;
    if (best !== null && gap >= best) return;
    for (const f of [0.25, 0.5, 0.75]) {
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      if (!pointInPolygon(x, y, poly)) return;
      if (distToPolyBoundary(x, y, poly) <= 1e-7) return;
    }
    best = gap;
  };
  // Chord direction must lie in the interior wedge (left of
  // either incident edge for CCW, right for CW) and head
  // away from the exterior wedge.
  const chordOk = (r: Reflex, dx: number, dy: number): boolean => {
    const dl = Math.hypot(dx, dy);
    if (dl <= 1e-12) return false;
    const inWedge =
      Math.max(
        sign * (r.ux * dy - r.uy * dx),
        sign * (r.wx * dy - r.wy * dx),
      ) > 1e-9;
    if (!inWedge) return false;
    const el = Math.hypot(r.ex, r.ey);
    return (r.ex * dx + r.ey * dy) / (el * dl) < -0.17;
  };
  for (const r of reflex) {
    for (let j = 0; j < n; j++) {
      if (j === r.idx || j === (r.idx + 1) % n) continue; // incident walls
      const wall = segs[j]!;
      if (wall.kind !== "line") continue;
      const { p1: a, p2: b } = wall;
      if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) continue;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const l2 = dx * dx + dy * dy;
      if (l2 <= 1e-18) continue;
      const len = Math.sqrt(l2);
      const t = ((r.x - a.x) * dx + (r.y - a.y) * dy) / l2;
      if (t * len <= 0.01 || (1 - t) * len <= 0.01) continue; // foot interior
      const fx = a.x + t * dx;
      const fy = a.y + t * dy;
      if (!chordOk(r, fx - r.x, fy - r.y)) continue;
      consider(Math.hypot(r.x - fx, r.y - fy), r.x, r.y, fx, fy);
    }
  }
  for (let i = 0; i < reflex.length; i++) {
    for (let j = i + 1; j < reflex.length; j++) {
      const a = reflex[i]!;
      const b = reflex[j]!;
      if (!chordOk(a, b.x - a.x, b.y - a.y)) continue;
      if (!chordOk(b, a.x - b.x, a.y - b.y)) continue;
      consider(Math.hypot(a.x - b.x, a.y - b.y), a.x, a.y, b.x, b.y);
    }
  }
  return best;
}

/** The outline's slit-capable narrowest width
 * (v426nonrectslitwidth, pocketslitguard §4.2): the
 * narrowest passage — bbox min side folded with the
 * parallel-wall gap (pocketNarrowestGap) — emitted on
 * loop_rings / child_outers ONLY when the outline is
 * slit-capable, i.e. its collapse distance exceeds
 * width/2 by more than the guard band (0.01). A
 * parallel-wall slit (rect / rounded rect / hexagon /
 * trapezoid, width 6.34) collapses at width/2+0.025
 * and flies a slit lobe at wallOff 3.175; a stadium /
 * disc of the same width collapses at width/2 exactly
 * and flies nothing, so a bare width field would
 * phantom-price the producer stadium slot whose
 * collapse already sits in the guard band. Widths
 * beyond twice the largest standard tool diameter
 * (25.4) can never sit in a slit band and are not
 * emitted (stored/parity records stay byte-identical);
 * a never-collapsing (9999) or hostile collapse emits
 * nothing. The estimator reads the field as slit-band
 * corroboration for a hand/inconsistent guard-band
 * collapse_mm. */
export function slitMinWidthMm(
  segs: ClassSeg[],
  poly: Pt[],
  collapseMm: number,
): number | null {
  if (!poly.length) return null;
  if (!Number.isFinite(collapseMm) || collapseMm >= 9999) return null;
  const xs = poly.map((pt) => pt.x);
  const ys = poly.map((pt) => pt.y);
  let width = Math.min(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
  const gap = pocketNarrowestGap(segs, poly);
  if (gap !== null) width = Math.min(width, gap);
  if (!(width > 0) || width > 25.4) return null;
  if (!(collapseMm > width / 2 + 0.01)) return null;
  return pyRound(width, 3);
}

/** Exact distance from a point to the classifier's segments —
 * lines and arcs honoured (ClassSeg arcs store a0→a1 CCW, so the
 * radial foot applies when the point's angle falls inside the
 * sweep, else the nearer endpoint; a circle is its circumference;
 * a poly is its discretised chain). The sampled-poly
 * distToPolyBoundary is cheaper per call but its chord error
 * (~0.00095 * R per 5-degree arc sample in V4) is a systematic bias in
 * an inradius the guard trusts as a lower bound — this form
 * measures against the true boundary, like distToLoopExact. */
export function distToClassSegs(px: number, py: number, segs: ClassSeg[]): number {
  let best = Infinity;
  for (const s of segs) {
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x;
      const dy = s.p2.y - s.p1.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((px - s.p1.x) * dx + (py - s.p1.y) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      best = Math.min(best, Math.hypot(px - (s.p1.x + t * dx), py - (s.p1.y + t * dy)));
    } else if (s.kind === "arc") {
      const a = (Math.atan2(py - s.c.y, px - s.c.x) * 180) / Math.PI;
      const sweep = pyMod(s.a1 - s.a0, 360) || 360;
      if (pyMod(a - s.a0, 360) <= sweep + 1e-9) {
        best = Math.min(best, Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r));
      } else {
        const e0x = s.c.x + s.r * Math.cos((s.a0 * Math.PI) / 180);
        const e0y = s.c.y + s.r * Math.sin((s.a0 * Math.PI) / 180);
        const e1x = s.c.x + s.r * Math.cos((s.a1 * Math.PI) / 180);
        const e1y = s.c.y + s.r * Math.sin((s.a1 * Math.PI) / 180);
        best = Math.min(best, Math.hypot(px - e0x, py - e0y), Math.hypot(px - e1x, py - e1y));
      }
    } else if (s.kind === "circle") {
      best = Math.min(best, Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r));
    } else {
      const pts = s.pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        const x1 = pts[i]!.x;
        const y1 = pts[i]!.y;
        const x2 = pts[i + 1]!.x;
        const y2 = pts[i + 1]!.y;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const l2 = dx * dx + dy * dy;
        let t = l2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / l2;
        t = Math.max(0, Math.min(1, t));
        best = Math.min(best, Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy)));
      }
    }
  }
  return best;
}

/** The island outline's outward kink joins
 * (v426kinkislandjoins): [delta, dMin, dMax] per convex
 * kink junction, window edges rounded INWARD like
 * contour_kink_joins_out, so the rounded descriptor never
 * subtracts the excess outside the measured window.
 * Empty when the island outline has no emitting junction
 * (tangent/rect/circle) — the record then carries no
 * field and prices as today. */
export function islandKinkJoinsOut(
  segs: ClassSeg[],
): [number, number, number][] {
  return contourFactors(segs).kinkJoinsOut.map(
    ([delta, dMin, dMax]) => [
      pyRound(delta, 3),
      Math.ceil(dMin * 1000) / 1000,
      Math.floor(dMax * 1000) / 1000,
    ],
  );
}

/** Exact sampled-gap distance index (v426wallgapdisttree):
 * AABB tree over the flattened target items (poly chains
 * become their subsegments, arcs get their tight
 * endpoint/cardinal bbox) so islandWallGapMm stops paying
 * O(samples x items) in each direction. The query takes
 * the running best as a cap: node bbox distance
 * lower-bounds every item in it, a node is pruned only
 * when that bound clears the best-so-far by a rounding
 * margin (admitted |coord|, r <= 1e7), and leaf distances
 * are the verbatim distToClassSegs expressions — a query
 * that cannot beat the cap returns the cap, so the
 * caller's Math.min is unchanged and the sampled gap is
 * identical on every input. Threshold + lazy build: the
 * first 8 queries run verbatim (a touching sample still
 * exits at gap 0 before any build, in sample order), and
 * the tree builds only past 32 queries / 64 items /
 * 16384 query-items. Verbatim fallback otherwise: few
 * queries/items, any non-finite or huge coord/r/angle,
 * negative radius, or a huge/non-finite query (NaN target
 * segs keep their NaN-poison semantics; a NaN cap is
 * absorbing under Math.min and returns NaN). */
function wallGapDistTree(
  segs: ClassSeg[],
  queryCount: number,
): (px: number, py: number, cap: number) => number {
  const verbatim = (px: number, py: number) =>
    distToClassSegs(px, py, segs);
  if (queryCount < 32) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  type Item = {
    seg: ClassSeg;
    minX: number; minY: number; maxX: number; maxY: number;
  };
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    leaf: Item[] | null; left: Node | null; right: Node | null;
  };
  const buildTree = (): Node | null => {
    const items: Item[] = [];
    for (const s of segs) {
      if (s.kind === "line" || s.kind === "poly") {
        const pts = s.kind === "line" ? [s.p1, s.p2] : s.pts;
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]!;
          const b = pts[i + 1]!;
          if (!ok(a.x) || !ok(a.y) || !ok(b.x) || !ok(b.y)) return null;
          items.push({
            seg: { kind: "line", p1: a, p2: b },
            minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y),
            maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y),
          });
        }
      } else {
        if (!ok(s.c.x) || !ok(s.c.y) || !ok(s.r) || s.r < 0) return null;
        const pad = 1e-7 + 1e-9 * s.r;
        let minX = s.c.x - s.r, maxX = s.c.x + s.r;
        let minY = s.c.y - s.r, maxY = s.c.y + s.r;
        if (s.kind === "arc") {
          if (!ok(s.a0) || !ok(s.a1)) return null;
          const sweep = pyMod(s.a1 - s.a0, 360) || 360;
          minX = Infinity; minY = Infinity;
          maxX = -Infinity; maxY = -Infinity;
          const eat = (x: number, y: number) => {
            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
          };
          for (const a of [s.a0, s.a1]) {
            eat(s.c.x + s.r * Math.cos((a * Math.PI) / 180),
              s.c.y + s.r * Math.sin((a * Math.PI) / 180));
          }
          const cardinals: [number, number, number][] = [
            [0, s.c.x + s.r, s.c.y], [90, s.c.x, s.c.y + s.r],
            [180, s.c.x - s.r, s.c.y], [270, s.c.x, s.c.y - s.r],
          ];
          for (const [a, x, y] of cardinals) {
            if (pyMod(a - s.a0, 360) <= sweep) eat(x, y);
          }
        }
        items.push({
          seg: s,
          minX: minX - pad, minY: minY - pad,
          maxX: maxX + pad, maxY: maxY + pad,
        });
      }
    }
    if (items.length <= 64 || queryCount * items.length < 16384) {
      return null;
    }
    const build = (lo: number, hi: number): Node => {
      let minX = Infinity, minY = Infinity;
      let maxX = -Infinity, maxY = -Infinity;
      let cMinX = Infinity, cMinY = Infinity;
      let cMaxX = -Infinity, cMaxY = -Infinity;
      for (let i = lo; i < hi; i++) {
        const it = items[i]!;
        minX = Math.min(minX, it.minX); maxX = Math.max(maxX, it.maxX);
        minY = Math.min(minY, it.minY); maxY = Math.max(maxY, it.maxY);
        const cx = (it.minX + it.maxX) / 2;
        const cy = (it.minY + it.maxY) / 2;
        cMinX = Math.min(cMinX, cx); cMaxX = Math.max(cMaxX, cx);
        cMinY = Math.min(cMinY, cy); cMaxY = Math.max(cMaxY, cy);
      }
      if (hi - lo <= 8) {
        return { minX, minY, maxX, maxY, leaf: items.slice(lo, hi), left: null, right: null };
      }
      const mid = (lo + hi) >> 1;
      if (cMaxX > cMinX || cMaxY > cMinY) {
        const byX = cMaxX - cMinX >= cMaxY - cMinY;
        const part = items.slice(lo, hi).sort((a, b) => byX
          ? (a.minX + a.maxX) - (b.minX + b.maxX)
          : (a.minY + a.maxY) - (b.minY + b.maxY));
        for (let i = 0; i < part.length; i++) items[lo + i] = part[i]!;
      }
      return {
        minX, minY, maxX, maxY, leaf: null,
        left: build(lo, mid), right: build(mid, hi),
      };
    };
    return build(0, items.length);
  };
  const exact = (px: number, py: number, s: ClassSeg): number => {
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x;
      const dy = s.p2.y - s.p1.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((px - s.p1.x) * dx + (py - s.p1.y) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (s.p1.x + t * dx), py - (s.p1.y + t * dy));
    }
    if (s.kind === "arc") {
      const a = (Math.atan2(py - s.c.y, px - s.c.x) * 180) / Math.PI;
      const sweep = pyMod(s.a1 - s.a0, 360) || 360;
      if (pyMod(a - s.a0, 360) <= sweep + 1e-9) {
        return Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r);
      }
      const e0x = s.c.x + s.r * Math.cos((s.a0 * Math.PI) / 180);
      const e0y = s.c.y + s.r * Math.sin((s.a0 * Math.PI) / 180);
      const e1x = s.c.x + s.r * Math.cos((s.a1 * Math.PI) / 180);
      const e1y = s.c.y + s.r * Math.sin((s.a1 * Math.PI) / 180);
      return Math.min(Math.hypot(px - e0x, py - e0y), Math.hypot(px - e1x, py - e1y));
    }
    if (s.kind === "circle") {
      return Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r);
    }
    return distToClassSegs(px, py, [s]);
  };
  let seen = 0;
  let tried = false;
  let root: Node | null = null;
  return (px: number, py: number, cap: number) => {
    if (!tried) {
      seen++;
      if (seen <= 8) return verbatim(px, py);
      tried = true;
      root = buildTree();
    }
    if (root === null) return verbatim(px, py);
    if (Number.isNaN(cap)) return NaN;
    if (!ok(px) || !ok(py)) return verbatim(px, py);
    let best = cap;
    const boundOf = (b: { minX: number; minY: number; maxX: number; maxY: number }) =>
      Math.hypot(
        Math.max(b.minX - px, 0, px - b.maxX),
        Math.max(b.minY - py, 0, py - b.maxY));
    const stack: Node[] = [root];
    const bounds: number[] = [boundOf(root)];
    while (stack.length) {
      const node = stack.pop()!;
      const bound = bounds.pop()!;
      if (bound >= best + 1e-7 + 1e-9 * best) continue;
      if (node.leaf) {
        for (const it of node.leaf) {
          if (boundOf(it) >= best + 1e-7 + 1e-9 * best) continue;
          best = Math.min(best, exact(px, py, it.seg));
        }
      } else {
        // Nearer child last so it pops first and tightens best.
        const leftBound = boundOf(node.left!);
        const rightBound = boundOf(node.right!);
        if (leftBound <= rightBound) {
          stack.push(node.right!, node.left!);
          bounds.push(rightBound, leftBound);
        } else {
          stack.push(node.left!, node.right!);
          bounds.push(leftBound, rightBound);
        }
      }
    }
    return best;
  };
}

/** Proving-gap / FaceSeg recompute memo
 * (v426gapfacesegrecompute, secondarcdisttree §4.1): the
 * classifier island sequence recomputes islandWallGapMm
 * ~10x and islandLineFaceDistances ~10x on the same
 * segs/innerSegs references (SecondArc provingGap +
 * FaceSeg's internal gap/lineFace, Third/Second FaceSeg +
 * direct lineFace, clip/shared/arc/faceOther FaceSeg
 * each), and both scans are quadratic. This memoizes
 * exactly those two scans by array identity, validated
 * on every lookup against an exact flat snapshot of
 * every numeric field the scans read (Object.is per
 * element: NaN hits, -0 misses), so any mutation of the
 * inputs between calls — coord, kind, poly pts, push,
 * reorder — misses and recomputes verbatim; a result is
 * stored only if a post-compute re-snapshot still
 * matches. Returned lineFace rows are fresh copies and
 * the stored copy is never the returned original, so
 * caller mutation of results cannot corrupt the memo.
 * Eligibility: outer.length >= 2 (SecondArc per-arc
 * single-seg wrappers never repeat; memoizing them
 * would add an O(island) snapshot per arc) and
 * estimated scan work >= 16384 (samples/items mirror
 * the scans); below that the verbatim scan runs with no
 * snapshot. Entries are capped: at 512 the WeakMap is
 * dropped whole (bounded memory, correctness-neutral).
 * Tangent/clip/other-gap/per-arc scans are untouched. */
type LineFaceDist = {
  index: number; d: number; len: number; interior: boolean;
  face: [number, number, number, number];
};
type GapFaceSegEntry = {
  snapOuter: number[];
  snapIsland: number[];
  gap?: number;
  lineFace?: LineFaceDist[];
};
let gapFaceSegMemo = new WeakMap<
  ClassSeg[], WeakMap<ClassSeg[], GapFaceSegEntry>
>();
let gapFaceSegMemoEntries = 0;

function gapFaceSegSnapshot(segs: ClassSeg[]): number[] {
  const out: number[] = [segs.length];
  for (const sg of segs) {
    if (sg.kind === "line") {
      out.push(0, sg.p1.x, sg.p1.y, sg.p2.x, sg.p2.y);
    } else if (sg.kind === "arc") {
      out.push(1, sg.c.x, sg.c.y, sg.r, sg.a0, sg.a1);
    } else if (sg.kind === "circle") {
      out.push(2, sg.c.x, sg.c.y, sg.r);
    } else {
      out.push(3, sg.pts.length);
      for (const pt of sg.pts) out.push(pt.x, pt.y);
    }
  }
  return out;
}

function gapFaceSegSnapEqual(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!Object.is(a[i], b[i])) return false;
  }
  return true;
}

function gapFaceSegCounts(segs: ClassSeg[]): {
  samples: number; items: number; lines: number;
} {
  let samples = 0, items = 0, lines = 0;
  for (const sg of segs) {
    if (sg.kind === "line") {
      samples += 2; items += 1; lines += 1;
    } else if (sg.kind === "arc") {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      samples += Math.max(1, Math.ceil(sweep / 2)) + 1;
      items += 1;
    } else if (sg.kind === "circle") {
      samples += 180; items += 1;
    } else {
      samples += sg.pts.length;
      items += Math.max(0, sg.pts.length - 1);
    }
  }
  return { samples, items, lines };
}

type GapFaceSegCtx = {
  entry: GapFaceSegEntry;
  byIsland: WeakMap<ClassSeg[], GapFaceSegEntry>;
  snapOuter: number[];
  snapIsland: number[];
};

function gapFaceSegCtx(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  work: number,
): GapFaceSegCtx | null {
  if (outerSegs.length < 2 || !(work >= 16384)) return null;
  let snapOuter: number[], snapIsland: number[];
  try {
    snapOuter = gapFaceSegSnapshot(outerSegs);
    snapIsland = gapFaceSegSnapshot(islandSegs);
  } catch {
    return null;
  }
  let byIsland = gapFaceSegMemo.get(outerSegs);
  if (byIsland === undefined) {
    byIsland = new WeakMap();
    gapFaceSegMemo.set(outerSegs, byIsland);
  }
  let entry = byIsland.get(islandSegs);
  if (entry !== undefined &&
      gapFaceSegSnapEqual(entry.snapOuter, snapOuter) &&
      gapFaceSegSnapEqual(entry.snapIsland, snapIsland)) {
    return { entry, byIsland, snapOuter, snapIsland };
  }
  if (entry === undefined) {
    if (++gapFaceSegMemoEntries > 512) {
      gapFaceSegMemo = new WeakMap();
      gapFaceSegMemoEntries = 1;
      byIsland = new WeakMap();
      gapFaceSegMemo.set(outerSegs, byIsland);
    }
    entry = { snapOuter, snapIsland };
    byIsland.set(islandSegs, entry);
  } else {
    entry.snapOuter = snapOuter;
    entry.snapIsland = snapIsland;
    delete entry.gap;
    delete entry.lineFace;
  }
  return { entry, byIsland, snapOuter, snapIsland };
}

function gapFaceSegStoreOk(
  ctx: GapFaceSegCtx,
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): boolean {
  if (gapFaceSegMemo.get(outerSegs) !== ctx.byIsland) return false;
  if (ctx.byIsland.get(islandSegs) !== ctx.entry) return false;
  try {
    return gapFaceSegSnapEqual(
      gapFaceSegSnapshot(outerSegs), ctx.snapOuter) &&
      gapFaceSegSnapEqual(
        gapFaceSegSnapshot(islandSegs), ctx.snapIsland);
  } catch {
    return false;
  }
}

/** True island-to-wall gap (mm, v426notchgap): the minimum
 * distance between the pocket outline boundary and an island
 * boundary — the channel width the finish ring must fit. The
 * bbox side gap the island fold used before overstates it at a
 * reentrant wall (L-notch: bbox gap 14, true gap 6), admitting
 * a finish tool whose ring the generator clips by the island
 * (finish_clipped_by_island when true gap < dia - 0.01).
 * Measured as the minimum over sampled points of each boundary
 * of the exact distance to the other boundary
 * (distToClassSegs): line endpoints are exact for line/arc
 * pairs (a parallel pair's endpoint distance is the gap), arcs
 * and circles are sampled every 2 degrees like the generator's
 * ringIslandGap chord, so an interior-interior arc minimum is
 * overstated only second-order in the sample step. Emitted
 * exact (V4.26 notchwallgapexact): flooring to 3 dp flipped
 * the dia - 0.01 gate for quarter-inch dias (EM4.7625 gate
 * 4.7525: true gap 4.7529 floored to 4.752, est 35.794 -> 0)
 * and the 0.01 hairline band (0.0109 -> 0.01 phantom), and
 * the floor never guaranteed under-truth on arc sampling
 * anyway. Returns Infinity when either boundary is empty. */
export function islandWallGapMm(outerSegs: ClassSeg[], islandSegs: ClassSeg[]): number {
  let ctx: GapFaceSegCtx | null = null;
  try {
    const o = gapFaceSegCounts(outerSegs);
    const i = gapFaceSegCounts(islandSegs);
    ctx = gapFaceSegCtx(outerSegs, islandSegs,
      i.samples * o.items + o.samples * i.items);
  } catch {
    ctx = null;
  }
  if (ctx !== null && ctx.entry.gap !== undefined) return ctx.entry.gap;
  const gap = islandWallGapMmScan(outerSegs, islandSegs);
  if (ctx !== null && gapFaceSegStoreOk(ctx, outerSegs, islandSegs)) {
    ctx.entry.gap = gap;
  }
  return gap;
}

function islandWallGapMmScan(outerSegs: ClassSeg[], islandSegs: ClassSeg[]): number {
  const samples = (segs: ClassSeg[]): Pt[] => {
    const pts: Pt[] = [];
    for (const sg of segs) {
      if (sg.kind === "line") {
        pts.push(sg.p1, sg.p2);
      } else if (sg.kind === "arc") {
        const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
        const n = Math.max(1, Math.ceil(sweep / 2));
        for (let i = 0; i <= n; i++) {
          const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
          pts.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
        }
      } else if (sg.kind === "circle") {
        for (let i = 0; i < 180; i++) {
          const a = (i * 2 * Math.PI) / 180;
          pts.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
        }
      } else {
        pts.push(...sg.pts);
      }
    }
    return pts;
  };
  let best = Infinity;
  const islandSamples = samples(islandSegs);
  const distOuter = wallGapDistTree(outerSegs, islandSamples.length);
  for (const pt of islandSamples) {
    best = Math.min(best, distOuter(pt.x, pt.y, best));
    if (best <= 0) return 0;
  }
  const outerSamples = samples(outerSegs);
  const distIsland = wallGapDistTree(islandSegs, outerSamples.length);
  for (const pt of outerSamples) {
    best = Math.min(best, distIsland(pt.x, pt.y, best));
    if (best <= 0) return 0;
  }
  return best;
}

/** Island reach from the wall (mm, v426islandthickness-
 * field): the farthest island-REGION point's distance to
 * the pocket outline, as a sampled lower bound floored to
 * 3 dp — or null when the reach sits within measurement
 * tolerance of the 0.01 hairline threshold (the record
 * then carries no field and consumers price/refuse as
 * today). Threshold-exact at 0.01, the generator's clip
 * boundary (measured: sliver reach < 0.01 flies 26,
 * reach >= 0.01 clips 0): a sampled point at >= 0.01
 * proves thick, and hairline is emitted only when the
 * whole region is proven < 0.01 — boundary intervals
 * refined until max(endpoint distances) + interval/2
 * (distance-to-wall is 1-Lipschitz along the boundary)
 * is < 0.01, plus an eroded-pocket containment check
 * proving no interior point reaches 0.01 (a square filling the
 * pocket at gap 0.004 has boundary reach 0.004 but
 * interior reach ~30 and clips; boundary-only reach would
 * falsely hairline it). Node caps return null rather than
 * an unproven value. */
export function islandWallReachMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  islandPoly: Pt[],
  outerPoly: Pt[],
): number | null {
  if (!outerSegs.length || !islandSegs.length) return null;
  const f = (x: number, y: number) => distToClassSegs(x, y, outerSegs);
  const floor3 = (v: number) => Math.floor((v + 1e-9) * 1000) / 1000;
  // Boundary intervals with exact on-seg midpoints: each
  // interval is a param range of one seg (poly edges become
  // line segs), len its arc length.
  type Interval = {
    sg: ClassSeg; t0: number; t1: number; len: number;
    fa: number; fb: number;
  };
  const pointAt = (sg: ClassSeg, t: number): Pt => {
    if (sg.kind === "line") {
      return { x: sg.p1.x + (sg.p2.x - sg.p1.x) * t, y: sg.p1.y + (sg.p2.y - sg.p1.y) * t };
    }
    if (sg.kind === "arc" || sg.kind === "circle") {
      const a0 = sg.kind === "arc" ? sg.a0 : 0;
      const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
      const a = ((a0 + sweep * t) * Math.PI) / 180;
      return { x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) };
    }
    const pts = sg.pts;
    const ft = Math.min(pts.length - 1, Math.max(0, t * (pts.length - 1)));
    const i = Math.min(pts.length - 2, Math.floor(ft));
    const u = ft - i;
    const a = pts[i]!, b = pts[i + 1]!;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
  };
  const segLen = (sg: ClassSeg): number => {
    if (sg.kind === "line") return Math.hypot(sg.p2.x - sg.p1.x, sg.p2.y - sg.p1.y);
    if (sg.kind === "arc" || sg.kind === "circle") {
      const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
      return (sg.r * sweep * Math.PI) / 180;
    }
    let L = 0;
    for (let i = 0; i + 1 < sg.pts.length; i++) {
      L += Math.hypot(sg.pts[i + 1]!.x - sg.pts[i]!.x, sg.pts[i + 1]!.y - sg.pts[i]!.y);
    }
    return L;
  };
  let sampled = 0;
  const stack: Interval[] = [];
  // Poly segs expand to per-edge lines: their param is not
  // arc-length uniform, so interval lengths would lie.
  const boundarySegs: ClassSeg[] = islandSegs.flatMap((sg) =>
    sg.kind === "poly"
      ? sg.pts.slice(0, -1).map((a, i): ClassSeg => ({
          kind: "line", p1: a, p2: sg.pts[i + 1]!,
        }))
      : [sg],
  );
  for (const sg of boundarySegs) {
    const L = segLen(sg);
    if (!(L > 0) || !Number.isFinite(L)) continue;
    const n = Math.max(1, Math.ceil(L / 0.5));
    let prevT = 0;
    let prevF = f(pointAt(sg, 0).x, pointAt(sg, 0).y);
    sampled = Math.max(sampled, prevF);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const pt = pointAt(sg, t);
      const fv = f(pt.x, pt.y);
      sampled = Math.max(sampled, fv);
      stack.push({ sg, t0: prevT, t1: t, len: L / n, fa: prevF, fb: fv });
      prevT = t;
      prevF = fv;
    }
  }
  if (!stack.length) return null;
  if (sampled >= 0.01) return floor3(sampled);
  // Refine boundary intervals that could still hide a
  // >= 0.01 point until every interval is proven < 0.01.
  let nodes = 0;
  while (stack.length) {
    const iv = stack.pop()!;
    if (Math.max(iv.fa, iv.fb) + iv.len / 2 < 0.01) continue;
    if (iv.len < 0.00025 || ++nodes > 100000) return null;
    const tm = (iv.t0 + iv.t1) / 2;
    const pm = pointAt(iv.sg, tm);
    const fm = f(pm.x, pm.y);
    sampled = Math.max(sampled, fm);
    if (sampled >= 0.01) return floor3(sampled);
    stack.push({ sg: iv.sg, t0: iv.t0, t1: tm, len: iv.len / 2, fa: iv.fa, fb: fm });
    stack.push({ sg: iv.sg, t0: tm, t1: iv.t1, len: iv.len / 2, fa: fm, fb: iv.fb });
  }
  // Boundary proven hairline; the interior must prove it
  // too (filling-square form). Points at distance >= 0.01
  // from the wall form the eroded pocket (outer offset
  // inward 0.01); the island boundary lies strictly inside
  // the 0.01 band, so it cannot cross the eroded boundary
  // — an interior deep point exists iff an eroded lobe is
  // contained in the island, i.e. an eroded boundary point
  // lies inside the island polygon. Offset failure reads
  // absent (null), never hairline.
  if (islandPoly.length < 3 || outerPoly.length < 3) return null;
  let erodedPts: Pt[] = [];
  if (outerSegs.length === 1 && outerSegs[0]!.kind === "circle") {
    const c = outerSegs[0]!;
    if (c.r <= 0.01) {
      erodedPts = [c.c];
    } else {
      for (let i = 0; i < 72; i++) {
        const a = (i * 5 * Math.PI) / 180;
        erodedPts.push({
          x: c.c.x + (c.r - 0.01) * Math.cos(a),
          y: c.c.y + (c.r - 0.01) * Math.sin(a),
        });
      }
    }
  } else {
    const geom = classSegsToGeomSegs(outerSegs, outerPoly);
    if (geom === null) return null;
    const d = polySignedArea(outerPoly) > 0 ? -0.01 : 0.01;
    const lobes = offsetLoopAll({ layer: "", segs: geom, closed: true }, d);
    if (!lobes.length) return null;
    erodedPts = lobes.flatMap((lobe) => loopPoints({ segs: lobe }));
  }
  for (const pt of erodedPts) {
    if (!pointInPolygon(pt.x, pt.y, islandPoly)) continue;
    const fv = f(pt.x, pt.y);
    if (fv >= 0.01 - 1e-6) return Math.max(0.01, floor3(fv));
    return null;
  }
  return floor3(sampled);
}

/** Proving face for the true island-to-wall gap
 * (v426wallgapface): the outer-boundary LINE segment attaining
 * islandWallGapMm, as [x1, y1, x2, y2]. When no line attains
 * it (an arc/circle/poly proving wall, wallgapface §4.2,
 * v426arcwallface), the face is the tangent segment at the
 * proving point — the outer-boundary point attaining the
 * gap — 2 mm long, shortened only to stay inside the outer
 * bbox: a step edge can rescue the channel only by sharing
 * the boundary at that point (the uniform ring clips there
 * whenever the guarded band holds), so only a sibling whose
 * bbox reaches the tangent segment can be sharing it, and
 * the reaching guard's phantom (circular pocket east gap 6
 * + deeper pocket west of the island: flown 0, est 18.694)
 * prices zero. Null only when neither form attains the gap
 * to tolerance. wall_gap_mm
 * alone names no proving side, so the finish estimator's
 * step-edge guard had to price whenever a qualifying sibling
 * reached within a diameter of the island, even with its step
 * edge on another wall (wallgapphantom §4.1). With the face,
 * only a sibling that can be sharing that segment guards.
 * Measured like the gap: each outer line segment's distance
 * to the island boundary is the minimum over the segment's
 * endpoints (exact distToClassSegs) and the island's sampled
 * points (2-degree arc/circle samples, as the gap) of the
 * point-to-segment distance — an over-estimate of the true
 * segment distance, so a segment emitted here (sampled
 * distance within 0.001 of the gap) truly attains the gap to
 * that tolerance. Ties go to the longer segment: at a
 * reentrant corner both faces attain the gap (L-notch y=44
 * and x=44 both sit 6 from the island top), and the longer
 * face is the channel the ring clips along, not the corner
 * point. */
type FoundFace = {
  index: number;
  gap: number;
  face: [number, number, number, number];
};

/** Per outer LINE segment, its sampled distance to the island
 * boundary (the islandWallGapFaceSeg measurement: exact
 * endpoint distances + island sample points, an over-estimate
 * of the true segment distance) and whether that distance is
 * attained at an interior point of the segment (an
 * endpoint-only attainment is the neighbouring segment's
 * corner, not this segment's channel). Shared by the proving,
 * second (v426secondchannelrecord, awaiting cohort merge) and
 * third (v426thirdchannel) channel rankings. */
function islandLineFaceDistances(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): LineFaceDist[] {
  let ctx: GapFaceSegCtx | null = null;
  try {
    const o = gapFaceSegCounts(outerSegs);
    const i = gapFaceSegCounts(islandSegs);
    ctx = gapFaceSegCtx(outerSegs, islandSegs,
      o.lines * (2 * i.items + i.samples));
  } catch {
    ctx = null;
  }
  const copy = (rows: LineFaceDist[]): LineFaceDist[] =>
    rows.map((c) => ({ ...c, face: [...c.face] as LineFaceDist["face"] }));
  if (ctx !== null && ctx.entry.lineFace !== undefined) {
    return copy(ctx.entry.lineFace);
  }
  const rows = islandLineFaceDistancesScan(outerSegs, islandSegs);
  if (ctx !== null && gapFaceSegStoreOk(ctx, outerSegs, islandSegs)) {
    ctx.entry.lineFace = copy(rows);
  }
  return rows;
}

function islandLineFaceDistancesScan(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): LineFaceDist[] {
  const islandPts: Pt[] = [];
  for (const sg of islandSegs) {
    if (sg.kind === "line") {
      islandPts.push(sg.p1, sg.p2);
    } else if (sg.kind === "arc") {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      const n = Math.max(1, Math.ceil(sweep / 2));
      for (let i = 0; i <= n; i++) {
        const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
        islandPts.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else if (sg.kind === "circle") {
      for (let i = 0; i < 180; i++) {
        const a = (i * 2 * Math.PI) / 180;
        islandPts.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      islandPts.push(...sg.pts);
    }
  }
  const out: LineFaceDist[] = [];
  for (let index = 0; index < outerSegs.length; index++) {
    const sg = outerSegs[index]!;
    if (sg.kind !== "line") continue;
    const dx = sg.p2.x - sg.p1.x;
    const dy = sg.p2.y - sg.p1.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) continue;
    let d = Math.min(
      distToClassSegs(sg.p1.x, sg.p1.y, islandSegs),
      distToClassSegs(sg.p2.x, sg.p2.y, islandSegs),
    );
    const samples: { tMm: number; dist: number }[] = [];
    for (const pt of islandPts) {
      const tRaw = ((pt.x - sg.p1.x) * dx + (pt.y - sg.p1.y) * dy) / (len * len);
      const t = Math.max(0, Math.min(1, tRaw));
      const dist = Math.hypot(pt.x - (sg.p1.x + t * dx), pt.y - (sg.p1.y + t * dy));
      samples.push({ tMm: tRaw * len, dist });
      d = Math.min(d, dist);
    }
    const interior = samples.some(
      (sm) => sm.tMm >= 0.002 && sm.tMm <= len - 0.002 && sm.dist <= d + 0.0015,
    );
    out.push({ index, d, len, interior, face: [sg.p1.x, sg.p1.y, sg.p2.x, sg.p2.y] });
  }
  return out;
}

function islandWallGapFaceSeg(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): FoundFace | null {
  const gap = islandWallGapMm(outerSegs, islandSegs);
  if (!Number.isFinite(gap)) return null;
  let best: { d: number; len: number; index: number; face: [number, number, number, number] } | null = null;
  for (const cand of islandLineFaceDistances(outerSegs, islandSegs)) {
    if (
      best === null || cand.d < best.d - 1e-9 ||
      (Math.abs(cand.d - best.d) <= 1e-9 && cand.len > best.len)
    ) {
      best = cand;
    }
  }
  return best !== null && best.d <= gap + 0.001
    ? { index: best.index, gap, face: best.face }
    : null;
}

export function islandWallGapFaceMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): [number, number, number, number] | null {
  return islandWallGapFaceSeg(outerSegs, islandSegs)?.face ??
    islandWallGapTangentFaceMm(outerSegs, islandSegs);
}

/** Y-band point-in-polygon index for the witness interior
 * grids (v426witnessgrid, distloopgrid §4.1): each grid
 * cell otherwise pays pointInPolygon's O(pts) scan
 * (~96x96 cells). pointInPolygon toggles edge j->i only
 * when (yi>py)!==(yj>py), i.e. py in [min(yi,yj),
 * max(yi,yj)); equal-y edges never toggle. Edges are
 * bucketed into every y-band their interval intersects
 * (the band function is monotone, so the query band is a
 * superset of the toggling edges) and the query re-applies
 * the verbatim toggle expression to that band only —
 * parity is order-free, so the boolean is identical for
 * every input. Small polys, any non-finite coordinate,
 * zero height, or long-edge insertion blowup (>16n) keep
 * the verbatim scan; py outside [minY, maxY) toggles no
 * edge. */
function witnessGridInside(
  poly: Pt[],
): (px: number, py: number) => boolean {
  const n = poly.length;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      return (px, py) => pointInPolygon(px, py, poly);
    }
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (n <= 64 || !(maxY > minY)) {
    return (px, py) => pointInPolygon(px, py, poly);
  }
  const bands = Math.min(256, Math.max(8, Math.ceil(Math.sqrt(n))));
  const bandH = (maxY - minY) / bands;
  if (!(bandH > 0) || !Number.isFinite(bandH)) {
    return (px, py) => pointInPolygon(px, py, poly);
  }
  const bandOf = (y: number): number =>
    Math.max(0, Math.min(bands - 1, Math.floor((y - minY) / bandH)));
  const buckets: number[][] = Array.from({ length: bands }, () => []);
  let insertions = 0;
  for (let i = 0; i < n; i++) {
    const yi = poly[i]!.y;
    const yj = poly[(i + n - 1) % n]!.y;
    if (yi === yj) continue;
    const lo = Math.min(yi, yj);
    const hi = Math.max(yi, yj);
    for (let b = bandOf(lo); b <= bandOf(hi); b++) {
      buckets[b]!.push(i);
      insertions++;
    }
    if (insertions > 16 * n) {
      return (px, py) => pointInPolygon(px, py, poly);
    }
  }
  return (px, py) => {
    if (!(py >= minY && py < maxY)) return false;
    let inside = false;
    for (const i of buckets[bandOf(py)]!) {
      const xi = poly[i]!.x;
      const yi = poly[i]!.y;
      const j = (i + n - 1) % n;
      const xj = poly[j]!.x;
      const yj = poly[j]!.y;
      if (yi > py !== yj > py &&
          px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
}

/** Exact candidate-to-wall distance index
 * (v426witnessdisttree): AABB tree over the flattened
 * outer items (poly chains become their subsegments,
 * arcs get their tight endpoint/cardinal bbox) so the
 * reach-witness candidate loop stops paying
 * O(candidates x outerSegs). Node bbox distance
 * lower-bounds every item in it; a node is pruned only
 * when that bound clears the best exact distance by a
 * rounding margin (admitted |coord|, r <= 1e7), and leaf
 * distances are the verbatim distToClassSegs expressions
 * — the min is order-free, so every candidate distance
 * is identical to the full scan. Verbatim fallback:
 * few queries/items, any non-finite or huge coord/r/
 * angle, negative radius, or a huge/non-finite query
 * (NaN outer segs keep their NaN-poison semantics). */
function witnessDistTree(
  outerSegs: ClassSeg[],
  queryCount: number,
): (px: number, py: number) => number {
  const verbatim = (px: number, py: number) =>
    distToClassSegs(px, py, outerSegs);
  if (queryCount < 16) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  type Item = {
    seg: ClassSeg;
    minX: number; minY: number; maxX: number; maxY: number;
  };
  const items: Item[] = [];
  for (const s of outerSegs) {
    if (s.kind === "line" || s.kind === "poly") {
      const pts = s.kind === "line" ? [s.p1, s.p2] : s.pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        if (!ok(a.x) || !ok(a.y) || !ok(b.x) || !ok(b.y)) return verbatim;
        items.push({
          seg: { kind: "line", p1: a, p2: b },
          minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y),
          maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y),
        });
      }
    } else {
      if (!ok(s.c.x) || !ok(s.c.y) || !ok(s.r) || s.r < 0) return verbatim;
      const pad = 1e-7 + 1e-9 * s.r;
      let minX = s.c.x - s.r, maxX = s.c.x + s.r;
      let minY = s.c.y - s.r, maxY = s.c.y + s.r;
      if (s.kind === "arc") {
        if (!ok(s.a0) || !ok(s.a1)) return verbatim;
        const sweep = pyMod(s.a1 - s.a0, 360) || 360;
        minX = Infinity; minY = Infinity;
        maxX = -Infinity; maxY = -Infinity;
        const eat = (x: number, y: number) => {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        };
        for (const a of [s.a0, s.a1]) {
          eat(s.c.x + s.r * Math.cos((a * Math.PI) / 180),
            s.c.y + s.r * Math.sin((a * Math.PI) / 180));
        }
        const cardinals: [number, number, number][] = [
          [0, s.c.x + s.r, s.c.y], [90, s.c.x, s.c.y + s.r],
          [180, s.c.x - s.r, s.c.y], [270, s.c.x, s.c.y - s.r],
        ];
        for (const [a, x, y] of cardinals) {
          if (pyMod(a - s.a0, 360) <= sweep) eat(x, y);
        }
      }
      items.push({
        seg: s,
        minX: minX - pad, minY: minY - pad,
        maxX: maxX + pad, maxY: maxY + pad,
      });
    }
  }
  if (items.length <= 64) return verbatim;
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    leaf: Item[] | null; left: Node | null; right: Node | null;
  };
  const build = (lo: number, hi: number): Node => {
    let minX = Infinity, minY = Infinity;
    let maxX = -Infinity, maxY = -Infinity;
    let cMinX = Infinity, cMinY = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity;
    for (let i = lo; i < hi; i++) {
      const it = items[i]!;
      minX = Math.min(minX, it.minX); maxX = Math.max(maxX, it.maxX);
      minY = Math.min(minY, it.minY); maxY = Math.max(maxY, it.maxY);
      const cx = (it.minX + it.maxX) / 2;
      const cy = (it.minY + it.maxY) / 2;
      cMinX = Math.min(cMinX, cx); cMaxX = Math.max(cMaxX, cx);
      cMinY = Math.min(cMinY, cy); cMaxY = Math.max(cMaxY, cy);
    }
    if (hi - lo <= 8) {
      return { minX, minY, maxX, maxY, leaf: items.slice(lo, hi), left: null, right: null };
    }
    const mid = (lo + hi) >> 1;
    if (cMaxX > cMinX || cMaxY > cMinY) {
      const byX = cMaxX - cMinX >= cMaxY - cMinY;
      const part = items.slice(lo, hi).sort((a, b) => byX
        ? (a.minX + a.maxX) - (b.minX + b.maxX)
        : (a.minY + a.maxY) - (b.minY + b.maxY));
      for (let i = 0; i < part.length; i++) items[lo + i] = part[i]!;
    }
    return {
      minX, minY, maxX, maxY, leaf: null,
      left: build(lo, mid), right: build(mid, hi),
    };
  };
  const root = build(0, items.length);
  const exact = (px: number, py: number, s: ClassSeg): number => {
    if (s.kind === "line") {
      const dx = s.p2.x - s.p1.x;
      const dy = s.p2.y - s.p1.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((px - s.p1.x) * dx + (py - s.p1.y) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (s.p1.x + t * dx), py - (s.p1.y + t * dy));
    }
    if (s.kind === "arc") {
      const a = (Math.atan2(py - s.c.y, px - s.c.x) * 180) / Math.PI;
      const sweep = pyMod(s.a1 - s.a0, 360) || 360;
      if (pyMod(a - s.a0, 360) <= sweep + 1e-9) {
        return Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r);
      }
      const e0x = s.c.x + s.r * Math.cos((s.a0 * Math.PI) / 180);
      const e0y = s.c.y + s.r * Math.sin((s.a0 * Math.PI) / 180);
      const e1x = s.c.x + s.r * Math.cos((s.a1 * Math.PI) / 180);
      const e1y = s.c.y + s.r * Math.sin((s.a1 * Math.PI) / 180);
      return Math.min(Math.hypot(px - e0x, py - e0y), Math.hypot(px - e1x, py - e1y));
    }
    if (s.kind === "circle") {
      return Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r);
    }
    return distToClassSegs(px, py, [s]);
  };
  return (px: number, py: number) => {
    if (!ok(px) || !ok(py)) return verbatim(px, py);
    let best = Infinity;
    const stack: Node[] = [root];
    while (stack.length) {
      const node = stack.pop()!;
      const dx = Math.max(node.minX - px, 0, px - node.maxX);
      const dy = Math.max(node.minY - py, 0, py - node.maxY);
      if (Math.hypot(dx, dy) >= best + 1e-7 + 1e-9 * best) continue;
      if (node.leaf) {
        for (const it of node.leaf) {
          best = Math.min(best, exact(px, py, it.seg));
        }
      } else {
        // Nearer child last so it pops first and tightens best.
        const bound = (n: Node) => Math.hypot(
          Math.max(n.minX - px, 0, px - n.maxX),
          Math.max(n.minY - py, 0, py - n.maxY));
        if (bound(node.left!) <= bound(node.right!)) {
          stack.push(node.right!, node.left!);
        } else {
          stack.push(node.left!, node.right!);
        }
      }
    }
    return best;
  };
}

/** Reach witness for a thick island at a hairline gap
 * (v426reachfaceproof): [px, py, fx1, fy1, fx2, fy2], an
 * island-REGION point P farthest (sampled) from the pocket
 * wall and the outer LINE segment F nearest P, or null.
 * Emitted only at wall_gap_mm <= 0.01 (the caller gates),
 * where the hairline bound prices the thick island as flown
 * (23.269 vs generator-clipped 0, even with a deeper
 * sibling's step ring — islandthicknessfield §4.1). The
 * witness is over the region, not the boundary: a square
 * filling the pocket at gap 0.004 has boundary reach 0.004
 * but a deep interior, and a C strip following the wall has
 * a thick bbox but every region point within 0.005 of the
 * wall — boundary samples plus an interior grid (point in
 * the island polygon) separate them. Null when the sampled
 * region reach is under the 0.01 threshold (hairline:
 * prices as today) or no outer line segment attains P's
 * wall distance (arc/circle/poly proving wall: prices as
 * today). Emitted exact (V4.26 wallgapcompanions: the
 * 3 dp record needed a 0.0115 margin over the consumer's
 * 0.01, so reach in [0.01, 0.0115) emitted nothing and
 * priced guarded — strip 0.0105 at 20.610 vs witness 0). */
export function islandReachWitnessMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  islandPoly: Pt[],
): [number, number, number, number, number, number] | null {
  if (!outerSegs.length || !islandSegs.length || islandPoly.length < 3) {
    return null;
  }
  const candidates: Pt[] = [];
  // Boundary samples, subdivided so a long edge's midpoint
  // (the thick rect's west edge) is a candidate, capped.
  let perim = 0;
  for (const sg of islandSegs) {
    if (sg.kind === "line") perim += Math.hypot(sg.p2.x - sg.p1.x, sg.p2.y - sg.p1.y);
    else if (sg.kind === "arc" || sg.kind === "circle") perim += 2 * Math.PI * sg.r;
    else for (let i = 0; i + 1 < sg.pts.length; i++) {
      perim += Math.hypot(sg.pts[i + 1]!.x - sg.pts[i]!.x, sg.pts[i + 1]!.y - sg.pts[i]!.y);
    }
  }
  const step = Math.max(0.5, perim / 8192);
  const edge = (a: Pt, b: Pt): void => {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const n = Math.max(1, Math.ceil(len / step));
    for (let i = 0; i <= n; i++) {
      candidates.push({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
    }
  };
  for (const sg of islandSegs) {
    if (sg.kind === "line") {
      edge(sg.p1, sg.p2);
    } else if (sg.kind === "arc" || sg.kind === "circle") {
      const a0 = sg.kind === "arc" ? sg.a0 : 0;
      const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
      const n = Math.max(1, Math.ceil(sweep / 2));
      for (let i = 0; i <= n; i++) {
        const a = ((a0 + (sweep * i) / n) * Math.PI) / 180;
        candidates.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      for (let i = 0; i + 1 < sg.pts.length; i++) edge(sg.pts[i]!, sg.pts[i + 1]!);
    }
  }
  // Interior grid over the island bbox: the filling-square
  // form's witness is interior, its boundary all hairline.
  const xs = islandPoly.map((p) => p.x);
  const ys = islandPoly.map((p) => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const gStep = Math.max(0.25, Math.max(maxX - minX, maxY - minY) / 96);
  const gridInside = witnessGridInside(islandPoly);
  for (let x = minX + gStep / 2; x < maxX; x += gStep) {
    for (let y = minY + gStep / 2; y < maxY; y += gStep) {
      if (gridInside(x, y)) candidates.push({ x, y });
    }
  }
  let best: Pt | null = null;
  let bestD = -1;
  const distOuter = witnessDistTree(outerSegs, candidates.length);
  for (const pt of candidates) {
    const d = distOuter(pt.x, pt.y);
    if (d > bestD) { bestD = d; best = pt; }
  }
  if (best === null || !(bestD >= 0.01)) return null;
  // The proving face: the outer line segment nearest P, its
  // projection inside the segment, attaining P's wall
  // distance (a nearer arc/circle/poly wall emits nothing).
  let face: [number, number, number, number] | null = null;
  let faceD = Infinity;
  for (const sg of outerSegs) {
    if (sg.kind !== "line") continue;
    const dx = sg.p2.x - sg.p1.x;
    const dy = sg.p2.y - sg.p1.y;
    const l2 = dx * dx + dy * dy;
    if (!(l2 > 0)) continue;
    const t = ((best.x - sg.p1.x) * dx + (best.y - sg.p1.y) * dy) / l2;
    if (t < 0 || t > 1) continue;
    const d = Math.hypot(best.x - (sg.p1.x + t * dx), best.y - (sg.p1.y + t * dy));
    if (d < faceD) { faceD = d; face = [sg.p1.x, sg.p1.y, sg.p2.x, sg.p2.y]; }
  }
  if (face === null || faceD > bestD + 0.001 || !(faceD >= 0.01)) return null;
  const w = [best.x, best.y, ...face].map((v) => (v === 0 ? 0 : v)) as
    [number, number, number, number, number, number];
  const dx = w[4] - w[2];
  const dy = w[5] - w[3];
  const l2 = dx * dx + dy * dy;
  if (!(l2 > 0)) return null;
  const t = ((w[0] - w[2]) * dx + (w[1] - w[3]) * dy) / l2;
  if (t < 0 || t > 1) return null;
  const d = Math.hypot(w[0] - (w[2] + t * dx), w[1] - (w[3] + t * dy));
  return d >= 0.01 - 1e-9 ? w : null; // consumer's epsilon
}

/** Tangent-segment proving face for an arc/circle/poly
 * proving wall (v426arcwallface): no line segment attains
 * the gap, so emit the tangent at the proving point. The
 * tangent face is clip-less by construction —
 * islandWallGapClipMm reads only the line-segment face
 * (islandWallGapFaceSeg), never this fallback. When the
 * proving segment is an arc/circle, its sweep/extent rides
 * along (v426arcsweepextent, islandWallGapArcMm): the
 * estimator proves a partial arc share from sibling bboxes
 * against the whole arc, which the tangent segment alone
 * cannot distinguish from a whole-arc rescue. */
function islandWallGapTangentFaceMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  only?: { index: number; gap: number },
): [number, number, number, number] | null {
  return islandWallGapTangentFaceArcMm(outerSegs, islandSegs, only)?.face ?? null;
}

type TangentFaceArc = {
  face: [number, number, number, number];
  arc: [number, number, number, number, number] | null;
};
type TangentCandResult = {
  d: number; p: Pt; tan: Pt;
  arc: [number, number, number, number, number] | null;
  endMarginMm: number;
};

/** Tangent-face golden-section recompute memo
 * (v426tangentfacesegrecompute): the classifier island
 * sequence runs the full coarse+golden tangent search
 * twice identically (FaceMm tangent fallback + ArcMm),
 * plus SecondArc's single-candidate search whose
 * candidate the full search already evaluated and
 * discarded — each candidate ~63+ distToClassSegs
 * queries over all island items, arcs-heavy sequences
 * tangent-bound (census in the brief). Identity memo
 * keyed on the outer/island array pair, validated by an
 * exact flat field snapshot (kind + every numeric field
 * the search reads) compared Object.is on every lookup:
 * any mutation misses and recomputes, a store happens
 * only when a post-compute re-snapshot still matches,
 * and returned face/arc arrays are fresh copies, so the
 * result is byte-identical to the verbatim scan for
 * every plain-data input. The full search's
 * per-candidate proving records ride along, so an
 * only={index,gap} lookup (SecondArc, after FaceMm in
 * classifier order) finishes from the cached candidate
 * through the same finish path instead of re-running
 * its golden section; only-first runs verbatim. Below
 * the estimated-work threshold the scan runs verbatim
 * with no snapshot and no entry. Composition: the
 * tangent-face distance tree indexes f(t) inside one
 * search and the gap/FaceSeg memo removes repeated
 * gap/lineFace scans — this wrapper sits around both,
 * keep all three at stack. */
const tangentFaceSegMemo = (() => {
  type Entry = {
    snapOuter: number[];
    snapIsland: number[];
    full: TangentFaceArc | null;
    perCand: Map<number, TangentCandResult[]>;
  };
  let table = new WeakMap<ClassSeg[], WeakMap<ClassSeg[], Entry>>();
  let entries = 0;
  const snapshot = (segs: ClassSeg[]): number[] => {
    const out: number[] = [];
    for (const sg of segs) {
      if (sg.kind === "line") {
        out.push(0, sg.p1.x, sg.p1.y, sg.p2.x, sg.p2.y);
      } else if (sg.kind === "arc") {
        out.push(1, sg.c.x, sg.c.y, sg.r, sg.a0, sg.a1);
      } else if (sg.kind === "circle") {
        out.push(2, sg.c.x, sg.c.y, sg.r);
      } else {
        out.push(3, sg.pts.length);
        for (const p of sg.pts) out.push(p.x, p.y);
      }
    }
    return out;
  };
  const sameSnap = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const copy = (r: TangentFaceArc | null): TangentFaceArc | null =>
    r === null ? null : {
      face: [...r.face] as TangentFaceArc["face"],
      arc: r.arc === null ? null : [...r.arc] as TangentFaceArc["arc"],
    };
  // Estimated scan work: candidate queries (coarse n+1 +
  // golden 62 + final f(t)) x island distance items.
  const estimatedWork = (outerSegs: ClassSeg[], islandSegs: ClassSeg[]): number => {
    let queries = 0;
    for (const sg of outerSegs) {
      if (sg.kind === "arc" || sg.kind === "circle") {
        if (!(sg.r > 0) || !Number.isFinite(sg.r)) continue;
        const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
        const step = Math.min(2, 180 / (Math.PI * sg.r));
        queries += Math.max(1, Math.ceil(sweep / step)) + 1 + 63;
      } else if (sg.kind === "poly") {
        for (let i = 0; i + 1 < sg.pts.length; i++) {
          const len = Math.hypot(
            sg.pts[i + 1]!.x - sg.pts[i]!.x, sg.pts[i + 1]!.y - sg.pts[i]!.y);
          if (!(len > 0)) continue;
          const step = Math.min(1, 1 / len);
          queries += Math.max(1, Math.ceil(1 / step)) + 1 + 63;
        }
      }
    }
    let items = 0;
    for (const sg of islandSegs) {
      items += sg.kind === "poly" ? Math.max(0, sg.pts.length - 1) : 1;
    }
    return queries * items;
  };
  return (
    outerSegs: ClassSeg[],
    islandSegs: ClassSeg[],
    only: { index: number; gap: number } | undefined,
    scan: () => { result: TangentFaceArc | null; perCand: Map<number, TangentCandResult[]> | null },
    finish: (proving: TangentCandResult, gap: number) => TangentFaceArc | null,
  ): TangentFaceArc | null => {
    let snapOuter: number[];
    let snapIsland: number[];
    try {
      if (!(estimatedWork(outerSegs, islandSegs) >= 16384)) {
        return scan().result;
      }
      snapOuter = snapshot(outerSegs);
      snapIsland = snapshot(islandSegs);
    } catch {
      return scan().result;
    }
    const entry = table.get(outerSegs)?.get(islandSegs);
    if (entry !== undefined &&
        sameSnap(entry.snapOuter, snapOuter) &&
        sameSnap(entry.snapIsland, snapIsland)) {
      if (only === undefined) return copy(entry.full);
      const cands = entry.perCand.get(only.index);
      if (cands === undefined || !cands.length) return null;
      let winner = cands[0]!;
      for (const cand of cands) if (cand.d < winner.d) winner = cand;
      return finish(winner, only.gap);
    }
    const { result, perCand } = scan();
    if (only === undefined && perCand !== null) {
      try {
        if (sameSnap(snapshot(outerSegs), snapOuter) &&
            sameSnap(snapshot(islandSegs), snapIsland)) {
          if (entries >= 512) {
            table = new WeakMap();
            entries = 0;
          }
          let inner = table.get(outerSegs);
          if (inner === undefined) {
            inner = new WeakMap();
            table.set(outerSegs, inner);
          }
          if (inner.get(islandSegs) === undefined) entries++;
          inner.set(islandSegs, {
            snapOuter, snapIsland, full: copy(result), perCand,
          });
        }
      } catch {
        // Snapshot failure after compute: result stands,
        // nothing is cached.
      }
    }
    return result;
  };
})();

function islandWallGapTangentFaceArcMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  only?: { index: number; gap: number },
): TangentFaceArc | null {
  return tangentFaceSegMemo(
    outerSegs, islandSegs, only,
    () => islandWallGapTangentFaceArcScan(outerSegs, islandSegs, only),
    (proving, gap) => tangentFaceFinish(outerSegs, proving, gap),
  );
}

/** Finish a proving candidate into the tangent face:
 * attaining check, bbox-clamped half-length, arc record
 * only at >= 1 mm end margin. Shared by the scan and
 * the memo's only-candidate hit, verbatim arithmetic. */
function tangentFaceFinish(
  outerSegs: ClassSeg[],
  proving: TangentCandResult,
  gap: number,
): TangentFaceArc | null {
  if (proving.d > gap + 0.001) return null;
  // Tangent half-length: 1 mm, shortened to keep both
  // endpoints inside the outer bbox (the estimator rejects a
  // face outside the loop bbox and falls back to the reaching
  // guard — safe, but the gain would be lost at a fillet
  // corner). Under 0.02 mm the segment cannot be told from
  // degenerate; emit nothing and price as today.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const eat = (p: Pt): void => {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  };
  for (const sg of outerSegs) {
    if (sg.kind === "line") { eat(sg.p1); eat(sg.p2); }
    else if (sg.kind === "circle") {
      eat({ x: sg.c.x - sg.r, y: sg.c.y - sg.r });
      eat({ x: sg.c.x + sg.r, y: sg.c.y + sg.r });
    } else if (sg.kind === "arc") {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      for (let i = 0; i <= 36; i++) {
        const a = ((sg.a0 + (sweep * i) / 36) * Math.PI) / 180;
        eat({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      for (const p of sg.pts) eat(p);
    }
  }
  const { p, tan } = proving;
  // Clamp to the bbox expanded by 0.009: the estimator's
  // face validation allows endpoints 0.01 outside the loop
  // bbox, and at a bbox-extreme proving point the exact
  // tangent runs along the bbox side while a numerically
  // refined angle a hair off it would clamp h to ~0.
  let h = 1;
  if (Math.abs(tan.x) > 1e-9) h = Math.min(h, Math.min(p.x - minX + 0.009, maxX + 0.009 - p.x) / Math.abs(tan.x));
  if (Math.abs(tan.y) > 1e-9) h = Math.min(h, Math.min(p.y - minY + 0.009, maxY + 0.009 - p.y) / Math.abs(tan.y));
  if (!(h >= 0.02)) return null;
  return {
    face: [p.x - tan.x * h, p.y - tan.y * h, p.x + tan.x * h, p.y + tan.y * h],
    arc: proving.arc !== null && proving.endMarginMm >= 1
      ? [...proving.arc] as TangentFaceArc["arc"]
      : null,
  };
}

function islandWallGapTangentFaceArcScan(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  only?: { index: number; gap: number },
): { result: TangentFaceArc | null; perCand: Map<number, TangentCandResult[]> | null } {
  const gap = only?.gap ?? islandWallGapMm(outerSegs, islandSegs);
  if (!Number.isFinite(gap)) return { result: null, perCand: null };
  // Curved/poly proving wall: find the proving point (the
  // outer-boundary point attaining the gap) on each
  // arc/circle/poly-edge, coarse-sampled at ~1 mm then
  // golden-section refined on the exact distance to the
  // island boundary, and emit the tangent segment there.
  type Cand = {
    index: number;
    at: (t: number) => Pt;
    tangent: (t: number) => Pt;
    t0: number;
    t1: number;
    step: number;
    // Proving-arc record (v426arcsweepextent) when this
    // candidate is an arc/circle segment; null for poly.
    arc: [number, number, number, number, number] | null;
  };
  const cands: Cand[] = [];
  for (let segIndex = 0; segIndex < outerSegs.length; segIndex++) {
    if (only !== undefined && segIndex !== only.index) continue;
    const sg = outerSegs[segIndex]!;
    if (sg.kind === "arc" || sg.kind === "circle") {
      if (!(sg.r > 0) || !Number.isFinite(sg.r)) continue;
      const a0 = sg.kind === "arc" ? sg.a0 : 0;
      const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
      const at = (deg: number): Pt => {
        const a = (deg * Math.PI) / 180;
        return { x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) };
      };
      cands.push({
        index: segIndex,
        at,
        tangent: (deg) => {
          const a = (deg * Math.PI) / 180;
          return { x: -Math.sin(a), y: Math.cos(a) };
        },
        t0: a0,
        t1: a0 + sweep,
        step: Math.min(2, 180 / (Math.PI * sg.r)),
        arc: [sg.c.x, sg.c.y, sg.r, pyMod(a0, 360), sweep],
      });
    } else if (sg.kind === "poly") {
      for (let i = 0; i + 1 < sg.pts.length; i++) {
        const p1 = sg.pts[i]!;
        const p2 = sg.pts[i + 1]!;
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (!(len > 0)) continue;
        cands.push({
          index: segIndex,
          at: (t) => ({ x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t }),
          tangent: () => ({ x: (p2.x - p1.x) / len, y: (p2.y - p1.y) / len }),
          t0: 0,
          t1: 1,
          step: Math.min(1, 1 / len),
          arc: null,
        });
      }
    }
  }
  let proving: TangentCandResult | null = null;
  const perCand = new Map<number, TangentCandResult[]>();
  for (const cand of cands) {
    const f = (t: number): number => {
      const p = cand.at(t);
      return distToClassSegs(p.x, p.y, islandSegs);
    };
    const n = Math.max(1, Math.ceil((cand.t1 - cand.t0) / cand.step));
    let bt = cand.t0;
    let bd = Infinity;
    for (let i = 0; i <= n; i++) {
      const t = cand.t0 + ((cand.t1 - cand.t0) * i) / n;
      const d = f(t);
      if (d < bd) { bd = d; bt = t; }
    }
    // Golden-section refinement on the coarse bracket; the
    // distance is locally unimodal there, and a non-smooth
    // minimum still shrinks the bracket onto it.
    let lo = Math.max(cand.t0, bt - cand.step);
    let hi = Math.min(cand.t1, bt + cand.step);
    const gr = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - gr * (hi - lo);
    let x2 = lo + gr * (hi - lo);
    let f1 = f(x1);
    let f2 = f(x2);
    for (let i = 0; i < 60 && hi - lo > 1e-9; i++) {
      if (f1 > f2) {
        lo = x1; x1 = x2; f1 = f2;
        x2 = lo + gr * (hi - lo); f2 = f(x2);
      } else {
        hi = x2; x2 = x1; f2 = f1;
        x1 = hi - gr * (hi - lo); f1 = f(x1);
      }
    }
    const t = (lo + hi) / 2;
    const ft = f(t);
    const d = Math.min(bd, ft);
    const tt = ft <= bd ? t : bt;
    const candResult: TangentCandResult = {
      d, p: cand.at(tt), tan: cand.tangent(tt), arc: cand.arc,
      // Arc-length margin (mm) from the proving point to the
      // nearer segment end; Infinity for a full circle. The
      // arc record is emitted only at >= 1 mm: nearer an end
      // the attaining direction need not be radial and the
      // neighbouring segment's ring decides the clip.
      endMarginMm: cand.arc === null || cand.arc[4] >= 360
        ? Infinity
        : cand.arc[2] * Math.min(tt - cand.t0, cand.t1 - tt) * Math.PI / 180,
    };
    const list = perCand.get(cand.index);
    if (list === undefined) perCand.set(cand.index, [candResult]);
    else list.push(candResult);
    if (proving === null || d < proving.d) proving = candResult;
  }
  return {
    result: proving === null ? null : tangentFaceFinish(outerSegs, proving, gap),
    perCand,
  };
}

/** Proving arc for the true island-to-wall gap
 * (v426arcsweepextent), as islands[].wall_gap_arc_mm
 * [cx, cy, r, a0Deg, sweepDeg], or null when a line face
 * attains the gap (the tangent form never engages; the
 * line-face interval is islandWallGapClipMm's, and an arc
 * neighbour of a line face is v426arcclipinterval's), the
 * proving wall is a poly, or the proving point sits under
 * 1 mm of arc from a segment end. Exact (V4.26
 * wallgapcompanions), a0 in [0, 360), sweep in (0, 360]. */
export function islandWallGapArcMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): [number, number, number, number, number] | null {
  if (islandWallGapFaceSeg(outerSegs, islandSegs) !== null) return null;
  const arc = islandWallGapTangentFaceArcMm(outerSegs, islandSegs)?.arc;
  if (!arc) return null;
  const exact = (v: number) => (v === 0 ? 0 : v);
  return [
    exact(arc[0]), exact(arc[1]), exact(arc[2]),
    exact(arc[3] >= 360 ? 0 : arc[3]), exact(Math.min(360, arc[4])),
  ];
}

/** Curved proving-wall reach witness (v426curvedprovingwall):
 * beside a true gap in [0.001, 0.011) at an arc/circle/poly
 * proving wall (no line segment attains the gap — that is
 * the line-face witness's territory, and this emits null
 * there), an island-region point P at reach >= 0.01
 * (exact emission, V4.26 wallgapcompanions — the 3 dp
 * record's 0.0115 margin left [0.01, 0.0115) unemitted)
 * from the proving wall element, local to the
 * proving point W (P's projection on the element within
 * 0.5 mm of W, inside the recorded 2 mm tangent face).
 * Arc/circle: [px, py, cx, cy, r] with radial reach —
 * tangent-line distance overstates reach on a concave wall
 * (hairline crescent: 0.0217 from the tangent line, 0.005
 * from the wall), so the centre/radius ride along and the
 * estimator recomputes radial reach. Poly:
 * [px, py, ex1, ey1, ex2, ey2], reach from the proving
 * edge. Null at gap < 0.001: exact circle-circle tangency
 * flies 10 moves (the tangent inner wire is not clipped),
 * so recorded gap 0 must never earn a witness. P is sought
 * on the inward normal through W, then island boundary
 * samples, then an interior grid — a hairline region
 * (every point within reach < 0.01) emits nothing and
 * prices as today. */
export function islandCurvedReachWitnessMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  islandPoly: Pt[],
): number[] | null {
  const gap = islandWallGapMm(outerSegs, islandSegs);
  if (!(gap >= 0.001 && gap < 0.011)) return null;
  if (islandWallGapFaceSeg(outerSegs, islandSegs) !== null) return null;
  if (!islandPoly.length) return null;
  // Proving element + point: coarse sample + golden refine
  // on the exact distance to the island boundary, as the
  // tangent face search.
  type Cand = {
    at: (t: number) => Pt;
    t0: number;
    t1: number;
    step: number;
    elem: { kind: "arc"; c: Pt; r: number } | { kind: "poly"; p1: Pt; p2: Pt };
  };
  const cands: Cand[] = [];
  for (const sg of outerSegs) {
    if (sg.kind === "arc" || sg.kind === "circle") {
      if (!(sg.r > 0) || !Number.isFinite(sg.r)) continue;
      const a0 = sg.kind === "arc" ? sg.a0 : 0;
      const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
      cands.push({
        at: (deg) => {
          const a = (deg * Math.PI) / 180;
          return { x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) };
        },
        t0: a0, t1: a0 + sweep,
        step: Math.min(2, 180 / (Math.PI * sg.r)),
        elem: { kind: "arc", c: sg.c, r: sg.r },
      });
    } else if (sg.kind === "poly") {
      for (let i = 0; i + 1 < sg.pts.length; i++) {
        const p1 = sg.pts[i]!;
        const p2 = sg.pts[i + 1]!;
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (!(len > 0)) continue;
        cands.push({
          at: (t) => ({ x: p1.x + (p2.x - p1.x) * t, y: p1.y + (p2.y - p1.y) * t }),
          t0: 0, t1: 1, step: Math.min(1, 1 / len),
          elem: { kind: "poly", p1, p2 },
        });
      }
    }
  }
  let proving: { d: number; p: Pt; elem: Cand["elem"] } | null = null;
  for (const cand of cands) {
    const f = (t: number): number => {
      const p = cand.at(t);
      return distToClassSegs(p.x, p.y, islandSegs);
    };
    const n = Math.max(1, Math.ceil((cand.t1 - cand.t0) / cand.step));
    let bt = cand.t0;
    let bd = Infinity;
    for (let i = 0; i <= n; i++) {
      const t = cand.t0 + ((cand.t1 - cand.t0) * i) / n;
      const d = f(t);
      if (d < bd) { bd = d; bt = t; }
    }
    let lo = Math.max(cand.t0, bt - cand.step);
    let hi = Math.min(cand.t1, bt + cand.step);
    const gr = (Math.sqrt(5) - 1) / 2;
    let x1 = hi - gr * (hi - lo);
    let x2 = lo + gr * (hi - lo);
    let f1 = f(x1);
    let f2 = f(x2);
    for (let i = 0; i < 60 && hi - lo > 1e-9; i++) {
      if (f1 > f2) {
        lo = x1; x1 = x2; f1 = f2;
        x2 = lo + gr * (hi - lo); f2 = f(x2);
      } else {
        hi = x2; x2 = x1; f2 = f1;
        x1 = hi - gr * (hi - lo); f1 = f(x1);
      }
    }
    const t = (lo + hi) / 2;
    const tt = f(t) <= bd ? t : bt;
    const d = Math.min(bd, f(t));
    if (proving === null || d < proving.d) {
      proving = { d, p: cand.at(tt), elem: cand.elem };
    }
  }
  if (proving === null || proving.d > gap + 0.001) return null;
  const { p: W, elem } = proving;
  const centroid = {
    x: islandPoly.reduce((s, p) => s + p.x, 0) / islandPoly.length,
    y: islandPoly.reduce((s, p) => s + p.y, 0) / islandPoly.length,
  };
  // Reach + projection locality of a candidate region point.
  const reachOf = (p: Pt): { reach: number; local: number } | null => {
    if (elem.kind === "arc") {
      const dc = Math.hypot(p.x - elem.c.x, p.y - elem.c.y);
      if (!(dc > 0)) return null;
      const wp = {
        x: elem.c.x + (elem.r * (p.x - elem.c.x)) / dc,
        y: elem.c.y + (elem.r * (p.y - elem.c.y)) / dc,
      };
      const chord = Math.hypot(wp.x - W.x, wp.y - W.y);
      const local = 2 * elem.r * Math.asin(Math.min(1, chord / (2 * elem.r)));
      return { reach: Math.abs(dc - elem.r), local };
    }
    const dx = elem.p2.x - elem.p1.x;
    const dy = elem.p2.y - elem.p1.y;
    const len = Math.hypot(dx, dy);
    const t = ((p.x - elem.p1.x) * dx + (p.y - elem.p1.y) * dy) / (len * len);
    if (t < 0 || t > 1) return null;
    const proj = { x: elem.p1.x + t * dx, y: elem.p1.y + t * dy };
    return {
      reach: Math.hypot(p.x - proj.x, p.y - proj.y),
      local: Math.hypot(proj.x - W.x, proj.y - W.y),
    };
  };
  const usable = (p: Pt): boolean => {
    const r = reachOf(p);
    return r !== null && r.reach >= 0.01 && r.local <= 0.5;
  };
  let P: Pt | null = null;
  // Inward normal through W first: the thick-island form.
  let u: Pt;
  if (elem.kind === "arc") {
    u = { x: (W.x - elem.c.x) / elem.r, y: (W.y - elem.c.y) / elem.r };
  } else {
    const dx = elem.p2.x - elem.p1.x;
    const dy = elem.p2.y - elem.p1.y;
    const len = Math.hypot(dx, dy);
    u = { x: -dy / len, y: dx / len };
  }
  if (u.x * (centroid.x - W.x) + u.y * (centroid.y - W.y) < 0) {
    u = { x: -u.x, y: -u.y };
  }
  // First step 0.0105, not 0.01: a point at reach exactly
  // 0.01 can recompute a hair under in fp and fail the
  // consumer's strict >= 0.01 (V4.26 wallgapcompanions).
  for (const t of [0.0105, 0.0115, 0.013, 0.016, 0.02, 0.03, 0.05, 0.08, 0.12, 0.2, 0.35, 0.6, 1, 1.7, 3]) {
    const p = { x: W.x + u.x * t, y: W.y + u.y * t };
    if (pointInPolygon(p.x, p.y, islandPoly) && usable(p)) { P = p; break; }
  }
  if (P === null) {
    // Island boundary samples (subdivided), most local first.
    const samples: Pt[] = [];
    const subdivide = (a: Pt, b: Pt) => {
      const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 0.1));
      for (let i = 0; i <= n; i++) {
        samples.push({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n });
      }
    };
    for (const sg of islandSegs) {
      if (sg.kind === "line") subdivide(sg.p1, sg.p2);
      else if (sg.kind === "poly") {
        for (let i = 0; i + 1 < sg.pts.length; i++) subdivide(sg.pts[i]!, sg.pts[i + 1]!);
      } else {
        const a0 = sg.kind === "arc" ? sg.a0 : 0;
        const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
        const n = Math.max(8, Math.ceil(sweep / 0.5));
        for (let i = 0; i <= n; i++) {
          const a = ((a0 + (sweep * i) / n) * Math.PI) / 180;
          samples.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
        }
      }
    }
    let bestLocal = Infinity;
    for (const p of samples) {
      const r = reachOf(p);
      if (r !== null && r.reach >= 0.01 && r.local <= 0.5 && r.local < bestLocal) {
        bestLocal = r.local;
        P = p;
      }
    }
  }
  if (P === null) {
    // Interior grid over the island bbox.
    const xs = islandPoly.map((p) => p.x);
    const ys = islandPoly.map((p) => p.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const step = Math.max(0.1, Math.max(maxX - minX, maxY - minY) / 96);
    const gridInside = witnessGridInside(islandPoly);
    let bestLocal = Infinity;
    for (let x = minX; x <= maxX; x += step) {
      for (let y = minY; y <= maxY; y += step) {
        if (!gridInside(x, y)) continue;
        const r = reachOf({ x, y });
        if (r !== null && r.reach >= 0.01 && r.local <= 0.5 && r.local < bestLocal) {
          bestLocal = r.local;
          P = { x, y };
        }
      }
    }
  }
  if (P === null) return null;
  const raw = elem.kind === "arc"
    ? [P.x, P.y, elem.c.x, elem.c.y, elem.r]
    : [P.x, P.y, elem.p1.x, elem.p1.y, elem.p2.x, elem.p2.y];
  const rounded = raw.map((v) => (v === 0 ? 0 : v));
  // The exact record must still prove reach >= 0.01.
  const rp = { x: rounded[0]!, y: rounded[1]! };
  let roundedReach: number;
  if (elem.kind === "arc") {
    roundedReach = Math.abs(
      Math.hypot(rp.x - rounded[2]!, rp.y - rounded[3]!) - rounded[4]!);
  } else {
    const dx = rounded[4]! - rounded[2]!;
    const dy = rounded[5]! - rounded[3]!;
    const len2 = dx * dx + dy * dy;
    if (!(len2 > 0)) return null;
    const t = Math.max(0, Math.min(1,
      ((rp.x - rounded[2]!) * dx + (rp.y - rounded[3]!) * dy) / len2));
    roundedReach = Math.hypot(
      rp.x - (rounded[2]! + t * dx), rp.y - (rounded[3]! + t * dy));
  }
  return roundedReach >= 0.01 ? rounded : null;
}

/** Attaining interval + face-end ring trims for the proving
 * face (v426facesharingexact), as islands[].wall_gap_clip_mm
 * [t0, t1, trim0, trim1], or null when no face attains the
 * gap, a face neighbour is not a line segment in loop order,
 * or no attaining island point has its perpendicular foot
 * on the face. t0..t1 is the largest contiguous interval
 * (mm along the face from its first endpoint) of island
 * boundary points attaining the gap: line/poly island
 * pieces are clipped analytically (foot on the face,
 * perpendicular distance within 0.0015 of the gap), arc /
 * circle pieces contribute their 2-degree sample points
 * only, so the interval never overstates attaining extent.
 * trim0/trim1 are the worst-case trims of the face's ring
 * segment at its ends, per tool radius, over the adjacent
 * segment's ring offset in [0, toolR] (uniform toolR, or a
 * step ring riding the adjacent wall at any depth): the
 * offset-line intersection at adjacent offset 0 and toolR,
 * clamped at 0 (a reentrant end extends the ring segment,
 * never trims it). The estimator compares the attaining
 * interval against the shared interval shortened by toolR
 * at each end; attaining island past the shortened step
 * interval meets the uniform ring tail and clips even when
 * a deeper sibling shares the face. Interval and trims exact
 * (V4.26 notchwallgapexact). */
function islandWallGapClipForMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  found: FoundFace,
): [number, number, number, number] | null {
  const { index, gap, face } = found;
  const nSegs = outerSegs.length;
  const prev = outerSegs[(index - 1 + nSegs) % nSegs]!;
  const next = outerSegs[(index + 1) % nSegs]!;
  if (prev.kind !== "line" || next.kind !== "line") return null;
  const near = (a: Pt, x: number, y: number) =>
    Math.hypot(a.x - x, a.y - y) <= 0.001;
  if (!near(prev.p2, face[0], face[1]) || !near(next.p1, face[2], face[3])) {
    return null;
  }
  const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
  if (!(faceLen > 0)) return null;
  const u = { x: (face[2] - face[0]) / faceLen, y: (face[3] - face[1]) / faceLen };
  // Loop orientation from sampled outer points (signed area).
  const outerPts: Pt[] = [];
  const eat = (pt: Pt) => { outerPts.push(pt); };
  for (const sg of outerSegs) {
    if (sg.kind === "line") eat(sg.p1);
    else if (sg.kind === "poly") sg.pts.forEach(eat);
    else if (sg.kind === "circle") {
      for (let i = 0; i < 36; i++) {
        const a = (i * 2 * Math.PI) / 36;
        eat({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      const n = Math.max(1, Math.ceil(sweep / 10));
      for (let i = 0; i < n; i++) {
        const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
        eat({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    }
  }
  let area2 = 0;
  for (let i = 0; i < outerPts.length; i++) {
    const a = outerPts[i]!;
    const b = outerPts[(i + 1) % outerPts.length]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(area2) < 1e-9) return null;
  const ccw = area2 > 0;
  const inward = (d: Pt): Pt => ccw ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
  const nrm = inward(u);
  // Ring-segment trim at one face end, per tool radius: the
  // face offset line (offset 1) meets the adjacent offset
  // line (offset d in {0, 1}); trim is measured inward from
  // the vertex along the face.
  const trimAt = (
    adj: { p1: Pt; p2: Pt },
    atStart: boolean,
  ): number | null => {
    const adjLen = Math.hypot(adj.p2.x - adj.p1.x, adj.p2.y - adj.p1.y);
    if (!(adjLen > 0)) return null;
    const au = {
      x: (adj.p2.x - adj.p1.x) / adjLen,
      y: (adj.p2.y - adj.p1.y) / adjLen,
    };
    const an = inward(au);
    const det = u.x * -au.y - u.y * -au.x;
    if (Math.abs(det) < 1e-9) {
      // Collinear neighbour: a same-direction continuation
      // extends the ring segment (trim <= 0); a backtrack
      // spike is degenerate and proves nothing.
      return u.x * au.x + u.y * au.y > 0 ? 0 : null;
    }
    let worst = -Infinity;
    for (const d of [0, 1]) {
      const rhs = {
        x: adj.p1.x + d * an.x - face[0] - nrm.x,
        y: adj.p1.y + d * an.y - face[1] - nrm.y,
      };
      const t = (rhs.x * -au.y - rhs.y * -au.x) / det;
      worst = Math.max(worst, atStart ? t : faceLen - t);
    }
    return Math.max(0, worst);
  };
  const trim0 = trimAt(prev, true);
  const trim1 = trimAt(next, false);
  if (trim0 === null || trim1 === null || trim0 > 1000 || trim1 > 1000) {
    return null;
  }
  // Attaining pieces along the face.
  const EPS = 0.0015;
  const pieces: [number, number][] = [];
  const th = (pt: Pt): [number, number] => [
    (pt.x - face[0]) * u.x + (pt.y - face[1]) * u.y,
    (pt.x - face[0]) * nrm.x + (pt.y - face[1]) * nrm.y,
  ];
  const linePiece = (a: Pt, b: Pt) => {
    const [ta, ha] = th(a);
    const [tb, hb] = th(b);
    let s0 = 0;
    let s1 = 1;
    const constrain = (v0: number, v1: number, lo: number, hi: number): boolean => {
      const dv = v1 - v0;
      if (Math.abs(dv) < 1e-12) return v0 >= lo && v0 <= hi;
      let loS = (lo - v0) / dv;
      let hiS = (hi - v0) / dv;
      if (loS > hiS) [loS, hiS] = [hiS, loS];
      s0 = Math.max(s0, loS);
      s1 = Math.min(s1, hiS);
      return s0 <= s1;
    };
    if (!constrain(ta, tb, 0, faceLen)) return;
    if (!constrain(ha, hb, -EPS, gap + EPS)) return;
    const tA = ta + (tb - ta) * s0;
    const tB = ta + (tb - ta) * s1;
    pieces.push([Math.min(tA, tB), Math.max(tA, tB)]);
  };
  const pointPiece = (pt: Pt) => {
    const [t, h] = th(pt);
    if (t >= 0 && t <= faceLen && h >= -EPS && h <= gap + EPS) {
      pieces.push([t, t]);
    }
  };
  for (const sg of islandSegs) {
    if (sg.kind === "line") {
      linePiece(sg.p1, sg.p2);
    } else if (sg.kind === "poly") {
      for (let i = 0; i + 1 < sg.pts.length; i++) {
        linePiece(sg.pts[i]!, sg.pts[i + 1]!);
      }
      if (sg.pts.length > 2) {
        const a = sg.pts[sg.pts.length - 1]!;
        const b = sg.pts[0]!;
        if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) linePiece(a, b);
      }
    } else if (sg.kind === "arc") {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      const n = Math.max(1, Math.ceil(sweep / 2));
      for (let i = 0; i <= n; i++) {
        const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
        pointPiece({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      for (let i = 0; i < 180; i++) {
        const a = (i * 2 * Math.PI) / 180;
        pointPiece({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    }
  }
  if (!pieces.length) return null;
  pieces.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const pc of pieces) {
    const last = merged[merged.length - 1];
    if (last && pc[0] <= last[1] + 0.002) last[1] = Math.max(last[1], pc[1]);
    else merged.push([...pc]);
  }
  merged.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  const [raw0, raw1] = merged[0]!;
  // Exact interval/trims (V4.26 notchwallgapexact): the
  // inward/up 3 dp rounding shrank the attaining interval
  // and inflated trims against exact faces/gaps.
  return [raw0, raw1, trim0, trim1];
}

/** Attaining interval + face-end ring trims for a proving
 * face with at least one tangent convex ARC neighbour
 * (v426arcclipinterval, facesharingexact §4.3), as
 * islands[].wall_gap_clip_mm [t0, t1, trim0, trim1], or
 * null when no line face attains the gap (an arc/circle
 * proving wall — a whole-arc step edge can rescue it and
 * stored fields cannot rule that out, so no interval is
 * emitted there), both neighbours are lines (the
 * v426facesharingexact form, stacked before this one), a
 * neighbour is a concave / non-tangent arc, poly or circle,
 * the neighbours are out of loop order, or no attaining
 * island point has its perpendicular foot on the face.
 * t0..t1 is the largest contiguous interval (mm along the
 * face from its first endpoint) of island boundary points
 * attaining the gap: line/poly island pieces are clipped
 * analytically (foot on the face, perpendicular distance
 * within 0.0015 of the gap), arc/circle pieces contribute
 * their 2-degree sample points only, so the interval never
 * overstates attaining extent. trim0/trim1 bound the
 * face ring segment's end trims per tool radius over the
 * adjacent segment's ring offset in [0, toolR]: a line
 * neighbour by the offset-line intersection at adjacent
 * offset 0 and toolR, clamped at 0 (a reentrant end extends
 * the ring segment, never trims it); a tangent convex arc
 * neighbour of radius R and turning angle turn by
 * tan(turn/2) * max(0, 1 - R / (gap + 0.01)) — the actual
 * join trim is max(0, toolR - R) * tan(turn/2) (the offset
 * arc meets the face offset line at the face end while
 * toolR <= R; past that the corner join sits
 * (toolR - R) * tan(turn/2) inside the face, and a smaller
 * adjacent offset only moves the join outward or makes
 * the variable-offset ring fall back to the uniform ring),
 * and the interval proof is only reached for
 * toolR <= gap + 0.01 (larger tools zero by the sub-toolR
 * band), so the coefficient bounds trim / toolR for every
 * relevant tool. The estimator compares the attaining
 * interval against the shared interval shortened by toolR
 * at each end; attaining island past the shortened step
 * interval meets the uniform ring tail and clips even when
 * a deeper sibling shares the face (rounded rect R10,
 * island [11,58,59,64]: attaining t 1..49, shortened step
 * t 3.175..46.825, flown 0; island [15,58,55,64] attains
 * t 5..45 inside it and flies 46). Interval and trims exact
 * (V4.26 notchwallgapexact). */
function islandWallGapArcClipForMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  found: FoundFace,
): [number, number, number, number] | null {
  const { index, gap, face } = found;
  const nSegs = outerSegs.length;
  const prev = outerSegs[(index - 1 + nSegs) % nSegs]!;
  const next = outerSegs[(index + 1) % nSegs]!;
  // This slice owns the arc-neighbour form only; the
  // line/line form is v426facesharingexact's (stacked
  // before this), so the stacked union is
  // islandWallGapClipMm(...) ?? islandWallGapArcClipMm(...).
  if (prev.kind !== "arc" && next.kind !== "arc") return null;
  const near = (a: Pt, x: number, y: number) =>
    Math.hypot(a.x - x, a.y - y) <= 0.001;
  const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
  if (!(faceLen > 0)) return null;
  const u = { x: (face[2] - face[0]) / faceLen, y: (face[3] - face[1]) / faceLen };
  // Loop orientation from sampled outer points (signed area).
  const outerPts: Pt[] = [];
  const eat = (pt: Pt) => { outerPts.push(pt); };
  for (const sg of outerSegs) {
    if (sg.kind === "line") eat(sg.p1);
    else if (sg.kind === "poly") sg.pts.forEach(eat);
    else if (sg.kind === "circle") {
      for (let i = 0; i < 36; i++) {
        const a = (i * 2 * Math.PI) / 36;
        eat({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      const n = Math.max(1, Math.ceil(sweep / 10));
      for (let i = 0; i < n; i++) {
        const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
        eat({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    }
  }
  let area2 = 0;
  for (let i = 0; i < outerPts.length; i++) {
    const a = outerPts[i]!;
    const b = outerPts[(i + 1) % outerPts.length]!;
    area2 += a.x * b.y - b.x * a.y;
  }
  if (Math.abs(area2) < 1e-9) return null;
  const ccw = area2 > 0;
  const inward = (d: Pt): Pt => ccw ? { x: -d.y, y: d.x } : { x: d.y, y: -d.x };
  const nrm = inward(u);
  // Ring-segment trim at one face end, per tool radius.
  const trimAt = (adj: ClassSeg, atStart: boolean): number | null => {
    const vx = atStart ? face[0] : face[2];
    const vy = atStart ? face[1] : face[3];
    if (adj.kind === "line") {
      // Neighbour must adjoin the face end in loop order.
      if (atStart ? !near(adj.p2, vx, vy) : !near(adj.p1, vx, vy)) return null;
      const adjLen = Math.hypot(adj.p2.x - adj.p1.x, adj.p2.y - adj.p1.y);
      if (!(adjLen > 0)) return null;
      const au = {
        x: (adj.p2.x - adj.p1.x) / adjLen,
        y: (adj.p2.y - adj.p1.y) / adjLen,
      };
      const an = inward(au);
      const det = u.x * -au.y - u.y * -au.x;
      if (Math.abs(det) < 1e-9) {
        // Collinear neighbour: a same-direction continuation
        // extends the ring segment (trim <= 0); a backtrack
        // spike is degenerate and proves nothing.
        return u.x * au.x + u.y * au.y > 0 ? 0 : null;
      }
      let worst = -Infinity;
      for (const d of [0, 1]) {
        const rhs = {
          x: adj.p1.x + d * an.x - face[0] - nrm.x,
          y: adj.p1.y + d * an.y - face[1] - nrm.y,
        };
        const t = (rhs.x * -au.y - rhs.y * -au.x) / det;
        worst = Math.max(worst, atStart ? t : faceLen - t);
      }
      return Math.max(0, worst);
    }
    if (adj.kind !== "arc") return null;
    if (!(adj.r > 0) || !Number.isFinite(adj.r)) return null;
    const ptAt = (deg: number): Pt => {
      const a = (deg * Math.PI) / 180;
      return { x: adj.c.x + adj.r * Math.cos(a), y: adj.c.y + adj.r * Math.sin(a) };
    };
    const p0 = ptAt(adj.a0);
    const p1 = ptAt(adj.a1);
    // Which stored endpoint adjoins the face end, and is the
    // arc traversed stored-CCW into / out of it?
    let nearDeg: number;
    let farDeg: number;
    let storedCcw: boolean;
    if (near(p1, vx, vy) && !near(p0, vx, vy)) {
      // Traversal reaches the face end at a1 (prev) or leaves
      // it backwards from a1 (next, reversed traversal).
      nearDeg = adj.a1; farDeg = adj.a0; storedCcw = atStart;
    } else if (near(p0, vx, vy) && !near(p1, vx, vy)) {
      nearDeg = adj.a0; farDeg = adj.a1; storedCcw = !atStart;
    } else {
      return null;
    }
    const sweepDeg = pyMod(adj.a1 - adj.a0, 360);
    if (!(sweepDeg > 0) || sweepDeg > 180) return null;
    // Tangent direction of travel at a stored angle.
    const tangent = (deg: number): Pt => {
      const a = (deg * Math.PI) / 180;
      const s = storedCcw ? 1 : -1;
      return { x: -Math.sin(a) * s, y: Math.cos(a) * s };
    };
    const tanNear = tangent(nearDeg);
    // Tangent to the face and continuing its direction: a
    // kinked or backtracking arc join is not modelled.
    if (Math.abs(tanNear.x * u.y - tanNear.y * u.x) > 0.001) return null;
    if (tanNear.x * u.x + tanNear.y * u.y < 0.999) return null;
    // Convex fillet: centre on the inward side of the face.
    // A concave arc (centre outward) joins the offset ring
    // across a bridge this model does not bound: no interval.
    const toCentre = { x: adj.c.x - vx, y: adj.c.y - vy };
    if (toCentre.x * nrm.x + toCentre.y * nrm.y < adj.r * 0.999) return null;
    // Turning angle across the arc, signed by loop sense:
    // prev turns from its far tangent into the face
    // direction, next from the face direction to its far
    // tangent. Convex turns toward the interior.
    const tanFar = tangent(farDeg);
    const from = atStart ? tanFar : u;
    const to = atStart ? u : tanFar;
    let turn = Math.atan2(
      from.x * to.y - from.y * to.x,
      from.x * to.x + from.y * to.y,
    );
    if (!ccw) turn = -turn;
    if (!(turn > 0) || turn > (170 * Math.PI) / 180) return null;
    if (Math.abs(turn - (sweepDeg * Math.PI) / 180) > 0.02) return null;
    const coeff = Math.tan(turn / 2) *
      Math.max(0, 1 - adj.r / (gap + 0.01));
    return coeff;
  };
  const trim0 = trimAt(prev, true);
  const trim1 = trimAt(next, false);
  if (trim0 === null || trim1 === null || trim0 > 1000 || trim1 > 1000) {
    return null;
  }
  // Attaining pieces along the face.
  const EPS = 0.0015;
  const pieces: [number, number][] = [];
  const th = (pt: Pt): [number, number] => [
    (pt.x - face[0]) * u.x + (pt.y - face[1]) * u.y,
    (pt.x - face[0]) * nrm.x + (pt.y - face[1]) * nrm.y,
  ];
  const linePiece = (a: Pt, b: Pt) => {
    const [ta, ha] = th(a);
    const [tb, hb] = th(b);
    let s0 = 0;
    let s1 = 1;
    const constrain = (v0: number, v1: number, lo: number, hi: number): boolean => {
      const dv = v1 - v0;
      if (Math.abs(dv) < 1e-12) return v0 >= lo && v0 <= hi;
      let loS = (lo - v0) / dv;
      let hiS = (hi - v0) / dv;
      if (loS > hiS) [loS, hiS] = [hiS, loS];
      s0 = Math.max(s0, loS);
      s1 = Math.min(s1, hiS);
      return s0 <= s1;
    };
    if (!constrain(ta, tb, 0, faceLen)) return;
    if (!constrain(ha, hb, -EPS, gap + EPS)) return;
    const tA = ta + (tb - ta) * s0;
    const tB = ta + (tb - ta) * s1;
    pieces.push([Math.min(tA, tB), Math.max(tA, tB)]);
  };
  const pointPiece = (pt: Pt) => {
    const [t, h] = th(pt);
    if (t >= 0 && t <= faceLen && h >= -EPS && h <= gap + EPS) {
      pieces.push([t, t]);
    }
  };
  for (const sg of islandSegs) {
    if (sg.kind === "line") {
      linePiece(sg.p1, sg.p2);
    } else if (sg.kind === "poly") {
      for (let i = 0; i + 1 < sg.pts.length; i++) {
        linePiece(sg.pts[i]!, sg.pts[i + 1]!);
      }
      if (sg.pts.length > 2) {
        const a = sg.pts[sg.pts.length - 1]!;
        const b = sg.pts[0]!;
        if (Math.hypot(a.x - b.x, a.y - b.y) > 1e-9) linePiece(a, b);
      }
    } else if (sg.kind === "arc") {
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      const n = Math.max(1, Math.ceil(sweep / 2));
      for (let i = 0; i <= n; i++) {
        const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
        pointPiece({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    } else {
      for (let i = 0; i < 180; i++) {
        const a = (i * 2 * Math.PI) / 180;
        pointPiece({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
      }
    }
  }
  if (!pieces.length) return null;
  pieces.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const pc of pieces) {
    const last = merged[merged.length - 1];
    if (last && pc[0] <= last[1] + 0.002) last[1] = Math.max(last[1], pc[1]);
    else merged.push([...pc]);
  }
  merged.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  const [raw0, raw1] = merged[0]!;
  // Exact interval/trims (V4.26 notchwallgapexact): the
  // inward/up 3 dp rounding shrank the attaining interval
  // and inflated trims against exact faces/gaps.
  return [raw0, raw1, trim0, trim1];
}

/** AABB index for islandWallGapSecondArcMm's own
 * quadratic halves (v426secondarcdisttree,
 * linefacedisttree 7ad9de93 §4.1): the per-arc
 * islandWallGapMm([arc], island) calls — A arcs x (P
 * island sample pts + arcSamples x I island items) —
 * and the inline lineface rescan — L eligible lines x
 * (2 endpoint queries x I + P sample scan). Census
 * (battery §0): proving gap/face residual dominates
 * (wallgap/lineface owners); this site is 22-43% of
 * SecondArc total dense, small dead. The inline
 * rescan's islandPts carry 181 circle pts, the
 * per-arc first half 180 — the extra pt is flagged
 * and skipped in per-arc leaves only, never blindly
 * reused. One builder, two trees: point items are the
 * flattened island boundary (line as-is, poly
 * subsegments, arc tight bbox + pad, circle bbox +
 * pad), sample items the islandPts181 point bboxes.
 * Node bounds lower-bound every leaf under them
 * (point-to-rect; arc: max of min rect-rect distance
 * to subarc bboxes at <= 8-degree subarcs and the
 * radial band bound; line: segment-to-rect), so
 * pruning only past best + 1e-7 + 1e-9*best (line
 * half + 0.0015 interior slack) cannot drop an
 * attaining leaf, and leaf distances are the verbatim
 * expressions — per-arc d, inline d/interior, and the
 * early-return order are identical every input.
 * arcGap preserves islandWallGapMm's half order: a
 * first-half 0 returns before the second half is
 * seen, NaN poisons via Math.min exactly. Verbatim
 * fallback per half: point exact queries
 * Qp = arcSamples + 2L < 32, items <= 64, or
 * Qp x items < 16384; sample upfront P <= 64, A < 8,
 * or A x P < 16384, lazy-inline P <= 64, L < 32, or
 * L x P < 16384 (A = outer arc/circle r > 0 finite,
 * L = exact eligible inline lines after proving/
 * collinear skips; lazy builds on the 9th admitted
 * line only when >= 16 eligible lines remain, so an
 * early return before that pays no build); any
 * non-finite/huge coord, negative/huge r, or
 * |angle| > 36000 island seg (point half) or
 * islandPt (sample half); non-admitted outer arc,
 * line endpoints, point query, or NaN line d0 keep
 * their verbatim scans. Empty/single-pt poly segs
 * contribute no point item, matching Infinity. */
function secondArcDistTree(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  provingLine: { index: number; face: [number, number, number, number] } | null,
): {
  islandPts: Pt[];
  point: ((x: number, y: number) => number) | null;
  arcGap: ((sg: Extract<ClassSeg, { kind: "arc" | "circle" }>) => number) | null;
  lineSamples: ((
    sg: { p1: Pt; p2: Pt },
    dx: number,
    dy: number,
    len: number,
    d0: number,
  ) => { d: number; interior: boolean }) | null;
} {
  const admitted = (v: number): boolean =>
    Number.isFinite(v) && Math.abs(v) <= 1e7;
  // islandPts181 verbatim (the inline rescan form);
  // extra[i] marks a circle's 181st pt, absent from
  // the per-arc 180-pt set.
  const islandPts: Pt[] = [];
  const extra: boolean[] = [];
  for (const sg of islandSegs) {
    if (sg.kind === "line") {
      islandPts.push(sg.p1, sg.p2);
      extra.push(false, false);
    } else if (sg.kind === "poly") {
      islandPts.push(...sg.pts);
      for (let i = 0; i < sg.pts.length; i++) extra.push(false);
    } else {
      const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
      const n = sg.kind === "arc" ? Math.max(1, Math.ceil(sweep / 2)) : 180;
      for (let i = 0; i <= n; i++) {
        const a0 = sg.kind === "arc" ? sg.a0 : 0;
        const a = ((a0 + (sweep * i) / n) * Math.PI) / 180;
        islandPts.push({
          x: sg.c.x + sg.r * Math.cos(a),
          y: sg.c.y + sg.r * Math.sin(a),
        });
        extra.push(sg.kind === "circle" && i === n);
      }
    }
  }
  // Exact query counts: A per-arc calls, their sample
  // total, L eligible inline lines (proving/collinear
  // skips replicated verbatim; early return only
  // reduces L).
  let arcCount = 0;
  let arcSamples = 0;
  let lineCount = 0;
  for (let index = 0; index < outerSegs.length; index++) {
    const sg = outerSegs[index]!;
    if (sg.kind === "arc" || sg.kind === "circle") {
      if (!(sg.r > 0) || !Number.isFinite(sg.r)) continue;
      arcCount++;
      arcSamples += sg.kind === "circle"
        ? 180
        : Math.max(1, Math.ceil((pyMod(sg.a1 - sg.a0, 360) || 360) / 2)) + 1;
    } else if (sg.kind === "line") {
      if (provingLine !== null && index === provingLine.index) continue;
      const len = Math.hypot(sg.p2.x - sg.p1.x, sg.p2.y - sg.p1.y);
      if (!(len > 0)) continue;
      if (provingLine !== null) {
        const [ax, ay, bx, by] = provingLine.face;
        const pdx = bx - ax;
        const pdy = by - ay;
        const plen = Math.hypot(pdx, pdy);
        if (plen > 0) {
          const cross = (px: number, py: number) =>
            Math.abs((px - ax) * pdy - (py - ay) * pdx) / plen;
          if (cross(sg.p1.x, sg.p1.y) <= 0.002 &&
              cross(sg.p2.x, sg.p2.y) <= 0.002) continue;
        }
      }
      lineCount++;
    }
  }
  type Item = {
    x0: number; y0: number; x1: number; y1: number;
    seg: ClassSeg | null;
    pt: Pt | null;
    extra: boolean;
  };
  type Node = {
    x0: number; y0: number; x1: number; y1: number;
    items: Item[] | null;
    left: Node | null;
    right: Node | null;
  };
  const build = (list: Item[]): Node => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const it of list) {
      x0 = Math.min(x0, it.x0); y0 = Math.min(y0, it.y0);
      x1 = Math.max(x1, it.x1); y1 = Math.max(y1, it.y1);
    }
    if (list.length <= 8) {
      return { x0, y0, x1, y1, items: list, left: null, right: null };
    }
    const axisX = x1 - x0 >= y1 - y0;
    const sorted = [...list].sort((a, b) =>
      axisX
        ? a.x0 + a.x1 - (b.x0 + b.x1)
        : a.y0 + a.y1 - (b.y0 + b.y1));
    const mid = sorted.length >> 1;
    return {
      x0, y0, x1, y1,
      items: null,
      left: build(sorted.slice(0, mid)),
      right: build(sorted.slice(mid)),
    };
  };
  // Point half: exact distToClassSegs(x, y, islandSegs).
  let point: ((x: number, y: number) => number) | null = null;
  let itemCount = 0;
  for (const s of islandSegs) {
    itemCount += s.kind === "poly" ? Math.max(0, s.pts.length - 1) : 1;
  }
  const pointQueries = arcSamples + 2 * lineCount;
  if (pointQueries >= 32 && itemCount > 64 &&
      pointQueries * itemCount >= 16384) {
    const items: Item[] = [];
    let ok = true;
    for (const s of islandSegs) {
      if (!ok) break;
      if (s.kind === "line") {
        if (!admitted(s.p1.x) || !admitted(s.p1.y) ||
            !admitted(s.p2.x) || !admitted(s.p2.y)) { ok = false; break; }
        items.push({
          x0: Math.min(s.p1.x, s.p2.x), y0: Math.min(s.p1.y, s.p2.y),
          x1: Math.max(s.p1.x, s.p2.x), y1: Math.max(s.p1.y, s.p2.y),
          seg: s, pt: null, extra: false,
        });
      } else if (s.kind === "arc" || s.kind === "circle") {
        if (!admitted(s.c.x) || !admitted(s.c.y) ||
            !Number.isFinite(s.r) || s.r < 0 || s.r > 1e7) { ok = false; break; }
        const pad = 1e-9 + s.r * 1e-12;
        if (s.kind === "circle") {
          items.push({
            x0: s.c.x - s.r - pad, y0: s.c.y - s.r - pad,
            x1: s.c.x + s.r + pad, y1: s.c.y + s.r + pad,
            seg: s, pt: null, extra: false,
          });
          continue;
        }
        if (!Number.isFinite(s.a0) || !Number.isFinite(s.a1) ||
            Math.abs(s.a0) > 36000 || Math.abs(s.a1) > 36000) { ok = false; break; }
        const sweep = pyMod(s.a1 - s.a0, 360) || 360;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        const eat = (aDeg: number): void => {
          const a = (aDeg * Math.PI) / 180;
          const x = s.c.x + s.r * Math.cos(a);
          const y = s.c.y + s.r * Math.sin(a);
          x0 = Math.min(x0, x); y0 = Math.min(y0, y);
          x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        };
        eat(s.a0);
        eat(s.a0 + sweep);
        for (const card of [0, 90, 180, 270]) {
          if (pyMod(card - s.a0, 360) <= sweep) eat(card);
        }
        items.push({
          x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad,
          seg: s, pt: null, extra: false,
        });
      } else {
        const pts = s.pts;
        for (let i = 0; i + 1 < pts.length; i++) {
          const a = pts[i]!, b = pts[i + 1]!;
          if (!admitted(a.x) || !admitted(a.y) ||
              !admitted(b.x) || !admitted(b.y)) { ok = false; break; }
          items.push({
            x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
            x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
            seg: { kind: "line", p1: a, p2: b }, pt: null, extra: false,
          });
        }
      }
    }
    if (ok) {
      const root = build(items);
      const leafDist = (px: number, py: number, s: ClassSeg): number => {
        if (s.kind === "line") {
          const dx = s.p2.x - s.p1.x;
          const dy = s.p2.y - s.p1.y;
          const l2 = dx * dx + dy * dy;
          let t = l2 === 0 ? 0 : ((px - s.p1.x) * dx + (py - s.p1.y) * dy) / l2;
          t = Math.max(0, Math.min(1, t));
          return Math.hypot(px - (s.p1.x + t * dx), py - (s.p1.y + t * dy));
        }
        if (s.kind === "arc") {
          const a = (Math.atan2(py - s.c.y, px - s.c.x) * 180) / Math.PI;
          const sweep = pyMod(s.a1 - s.a0, 360) || 360;
          if (pyMod(a - s.a0, 360) <= sweep + 1e-9) {
            return Math.abs(Math.hypot(px - s.c.x, py - s.c.y) - s.r);
          }
          const e0x = s.c.x + s.r * Math.cos((s.a0 * Math.PI) / 180);
          const e0y = s.c.y + s.r * Math.sin((s.a0 * Math.PI) / 180);
          const e1x = s.c.x + s.r * Math.cos((s.a1 * Math.PI) / 180);
          const e1y = s.c.y + s.r * Math.sin((s.a1 * Math.PI) / 180);
          return Math.min(Math.hypot(px - e0x, py - e0y), Math.hypot(px - e1x, py - e1y));
        }
        // circle (poly items were flattened to lines above)
        const c = s as { c: Pt; r: number };
        return Math.abs(Math.hypot(px - c.c.x, py - c.c.y) - c.r);
      };
      point = (px: number, py: number): number => {
        if (!admitted(px) || !admitted(py)) {
          return distToClassSegs(px, py, islandSegs);
        }
        let best = Infinity;
        const bound = (nd: Node): number => {
          const dx = px < nd.x0 ? nd.x0 - px : px > nd.x1 ? px - nd.x1 : 0;
          const dy = py < nd.y0 ? nd.y0 - py : py > nd.y1 ? py - nd.y1 : 0;
          return Math.hypot(dx, dy);
        };
        const stack: Node[] = [root];
        while (stack.length) {
          const nd = stack.pop()!;
          if (bound(nd) >= best + 1e-7 + 1e-9 * best) continue;
          if (nd.items !== null) {
            for (const it of nd.items) {
              best = Math.min(best, leafDist(px, py, it.seg!));
            }
          } else {
            const l = nd.left!, r = nd.right!;
            if (bound(l) <= bound(r)) stack.push(r, l);
            else stack.push(l, r);
          }
        }
        return best;
      };
    }
  }
  // Sample half: islandPts181 tree, upfront for the
  // per-arc queries or lazy for the inline rescan.
  const ptsAdmitted = islandPts.every(
    (pt) => admitted(pt.x) && admitted(pt.y));
  const sampleUpfront = ptsAdmitted && islandPts.length > 64 &&
    arcCount >= 8 && arcCount * islandPts.length >= 16384;
  const sampleLazy = ptsAdmitted && islandPts.length > 64 &&
    lineCount >= 32 && lineCount * islandPts.length >= 16384;
  let sampleRoot: Node | null = null;
  const buildSample = (): Node => {
    if (sampleRoot === null) {
      sampleRoot = build(islandPts.map((pt, i) => ({
        x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y,
        seg: null, pt, extra: extra[i]!,
      })));
    }
    return sampleRoot;
  };
  if (sampleUpfront) buildSample();
  // Exact min over the 180-pt set of dist(pt, [sg]).
  const arcQuery = (
    sg: Extract<ClassSeg, { kind: "arc" | "circle" }>,
  ): number => {
    const root = buildSample();
    const a0 = sg.kind === "arc" ? sg.a0 : 0;
    const sweep = sg.kind === "arc" ? pyMod(sg.a1 - sg.a0, 360) || 360 : 360;
    const pad = 1e-9 + sg.r * 1e-12;
    const k = Math.max(1, Math.ceil(sweep / 8));
    const subs: { x0: number; y0: number; x1: number; y1: number }[] = [];
    for (let j = 0; j < k; j++) {
      const subA0 = a0 + (sweep * j) / k;
      const subSweep = sweep / k;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      const eat = (aDeg: number): void => {
        const a = (aDeg * Math.PI) / 180;
        const x = sg.c.x + sg.r * Math.cos(a);
        const y = sg.c.y + sg.r * Math.sin(a);
        x0 = Math.min(x0, x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, x); y1 = Math.max(y1, y);
      };
      eat(subA0);
      eat(subA0 + subSweep);
      for (const card of [0, 90, 180, 270]) {
        if (pyMod(card - subA0, 360) <= subSweep) eat(card);
      }
      subs.push({ x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad });
    }
    const bound = (nd: Node): number => {
      let b = Infinity;
      for (const sub of subs) {
        const dx = Math.max(sub.x0 - nd.x1, nd.x0 - sub.x1, 0);
        const dy = Math.max(sub.y0 - nd.y1, nd.y0 - sub.y1, 0);
        b = Math.min(b, Math.hypot(dx, dy));
        if (b === 0) break;
      }
      // Radial band: every pt under nd has |pt - c| in
      // [dmin, dmax], and dist(pt, arc) >= ||pt-c| - r|.
      const cdx = sg.c.x < nd.x0 ? nd.x0 - sg.c.x
        : sg.c.x > nd.x1 ? sg.c.x - nd.x1 : 0;
      const cdy = sg.c.y < nd.y0 ? nd.y0 - sg.c.y
        : sg.c.y > nd.y1 ? sg.c.y - nd.y1 : 0;
      const dmin = Math.hypot(cdx, cdy);
      const dmax = Math.max(
        Math.hypot(nd.x0 - sg.c.x, nd.y0 - sg.c.y),
        Math.hypot(nd.x0 - sg.c.x, nd.y1 - sg.c.y),
        Math.hypot(nd.x1 - sg.c.x, nd.y0 - sg.c.y),
        Math.hypot(nd.x1 - sg.c.x, nd.y1 - sg.c.y),
      );
      const radial = sg.r < dmin ? dmin - sg.r
        : sg.r > dmax ? sg.r - dmax : 0;
      return Math.max(b, radial);
    };
    let best = Infinity;
    const stack: [Node, number][] = [[root, bound(root)]];
    while (stack.length) {
      const [nd, ndBound] = stack.pop()!;
      if (ndBound >= best + 1e-7 + 1e-9 * best) continue;
      if (nd.items !== null) {
        for (const it of nd.items) {
          if (it.extra) continue;
          best = Math.min(best, distToClassSegs(it.pt!.x, it.pt!.y, [sg]));
        }
      } else {
        const l = nd.left!, r = nd.right!;
        const bl = bound(l), br = bound(r);
        if (bl <= br) stack.push([r, br], [l, bl]);
        else stack.push([l, bl], [r, br]);
      }
    }
    return best;
  };
  // Exact islandWallGapMm([sg], islandSegs), half
  // order and NaN/0 semantics verbatim.
  let arcGap: ((
    sg: Extract<ClassSeg, { kind: "arc" | "circle" }>,
  ) => number) | null = null;
  if (point !== null || sampleUpfront) {
    arcGap = (sg) => {
      if (!admitted(sg.c.x) || !admitted(sg.c.y) || sg.r > 1e7 ||
          (sg.kind === "arc" &&
            (!Number.isFinite(sg.a0) || !Number.isFinite(sg.a1) ||
              Math.abs(sg.a0) > 36000 || Math.abs(sg.a1) > 36000))) {
        return islandWallGapMm([sg], islandSegs);
      }
      let best = Infinity;
      if (sampleUpfront) {
        best = arcQuery(sg);
      } else {
        for (let i = 0; i < islandPts.length; i++) {
          if (extra[i]) continue;
          const pt = islandPts[i]!;
          best = Math.min(best, distToClassSegs(pt.x, pt.y, [sg]));
          if (best <= 0) return 0;
        }
      }
      if (best <= 0) return 0;
      const samples: Pt[] = [];
      if (sg.kind === "arc") {
        const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
        const n = Math.max(1, Math.ceil(sweep / 2));
        for (let i = 0; i <= n; i++) {
          const a = ((sg.a0 + (sweep * i) / n) * Math.PI) / 180;
          samples.push({
            x: sg.c.x + sg.r * Math.cos(a),
            y: sg.c.y + sg.r * Math.sin(a),
          });
        }
      } else {
        for (let i = 0; i < 180; i++) {
          const a = (i * 2 * Math.PI) / 180;
          samples.push({
            x: sg.c.x + sg.r * Math.cos(a),
            y: sg.c.y + sg.r * Math.sin(a),
          });
        }
      }
      for (const pt of samples) {
        best = Math.min(best, point !== null
          ? point(pt.x, pt.y)
          : distToClassSegs(pt.x, pt.y, islandSegs));
        if (best <= 0) return 0;
      }
      return best;
    };
  }
  // Inline line sample scan, indexed or verbatim.
  const verbatimLine = (
    sg: { p1: Pt; p2: Pt }, dx: number, dy: number,
    len: number, d0: number,
  ): { d: number; interior: boolean } => {
    let d = d0;
    const samples: { tMm: number; dist: number }[] = [];
    for (const pt of islandPts) {
      const tRaw = ((pt.x - sg.p1.x) * dx + (pt.y - sg.p1.y) * dy) / (len * len);
      const t = Math.max(0, Math.min(1, tRaw));
      const dist = Math.hypot(pt.x - (sg.p1.x + t * dx), pt.y - (sg.p1.y + t * dy));
      samples.push({ tMm: tRaw * len, dist });
      d = Math.min(d, dist);
    }
    return {
      d,
      interior: samples.some(
        (sm) => sm.tMm >= 0.002 && sm.tMm <= len - 0.002 && sm.dist <= d + 0.0015,
      ),
    };
  };
  const indexedLine = (
    sg: { p1: Pt; p2: Pt }, dx: number, dy: number,
    len: number, d0: number,
  ): { d: number; interior: boolean } => {
    const root = buildSample();
    let best = d0;
    const candidates: number[] = [];
    // Segment-to-rect distance: a lower bound on every
    // islandPt-to-segment distance under the node.
    const bound = (nd: Node): number => {
      let t0 = 0, t1 = 1;
      if (dx === 0) {
        if (sg.p1.x < nd.x0 || sg.p1.x > nd.x1) t0 = 2;
      } else {
        let ta = (nd.x0 - sg.p1.x) / dx;
        let tb = (nd.x1 - sg.p1.x) / dx;
        if (ta > tb) { const t = ta; ta = tb; tb = t; }
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      }
      if (dy === 0) {
        if (sg.p1.y < nd.y0 || sg.p1.y > nd.y1) t0 = 2;
      } else {
        let ta = (nd.y0 - sg.p1.y) / dy;
        let tb = (nd.y1 - sg.p1.y) / dy;
        if (ta > tb) { const t = ta; ta = tb; tb = t; }
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
      }
      if (t0 <= t1) return 0;
      let b = Infinity;
      for (const p of [sg.p1, sg.p2]) {
        const ex = p.x < nd.x0 ? nd.x0 - p.x : p.x > nd.x1 ? p.x - nd.x1 : 0;
        const ey = p.y < nd.y0 ? nd.y0 - p.y : p.y > nd.y1 ? p.y - nd.y1 : 0;
        b = Math.min(b, Math.hypot(ex, ey));
      }
      for (const [cx, cy] of [
        [nd.x0, nd.y0], [nd.x0, nd.y1], [nd.x1, nd.y0], [nd.x1, nd.y1],
      ] as const) {
        const tRaw = ((cx - sg.p1.x) * dx + (cy - sg.p1.y) * dy) / (len * len);
        const t = Math.max(0, Math.min(1, tRaw));
        b = Math.min(b, Math.hypot(cx - (sg.p1.x + t * dx), cy - (sg.p1.y + t * dy)));
      }
      return b;
    };
    const stack: [Node, number][] = [[root, bound(root)]];
    while (stack.length) {
      const [nd, ndBound] = stack.pop()!;
      if (ndBound >= best + 0.0015 + 1e-7 + 1e-9 * best) continue;
      if (nd.items !== null) {
        for (const it of nd.items) {
          const pt = it.pt!;
          const tRaw = ((pt.x - sg.p1.x) * dx + (pt.y - sg.p1.y) * dy) / (len * len);
          const t = Math.max(0, Math.min(1, tRaw));
          const dist = Math.hypot(pt.x - (sg.p1.x + t * dx), pt.y - (sg.p1.y + t * dy));
          best = Math.min(best, dist);
          const tMm = tRaw * len;
          if (tMm >= 0.002 && tMm <= len - 0.002 && dist <= best + 0.0015) {
            candidates.push(dist);
          }
        }
      } else {
        const l = nd.left!, r = nd.right!;
        const bl = bound(l), br = bound(r);
        if (bl <= br) stack.push([r, br], [l, bl]);
        else stack.push([l, bl], [r, br]);
      }
    }
    return {
      d: best,
      interior: candidates.some((dist) => dist <= best + 0.0015),
    };
  };
  let lineSamples: ((
    sg: { p1: Pt; p2: Pt }, dx: number, dy: number,
    len: number, d0: number,
  ) => { d: number; interior: boolean }) | null = null;
  if (sampleUpfront || sampleLazy) {
    let admittedCalls = 0;
    lineSamples = (sg, dx, dy, len, d0) => {
      if (Number.isNaN(d0) ||
          !admitted(sg.p1.x) || !admitted(sg.p1.y) ||
          !admitted(sg.p2.x) || !admitted(sg.p2.y)) {
        return verbatimLine(sg, dx, dy, len, d0);
      }
      if (sampleRoot !== null) return indexedLine(sg, dx, dy, len, d0);
      admittedCalls++;
      if (admittedCalls <= 8 || lineCount - admittedCalls < 16) {
        return verbatimLine(sg, dx, dy, len, d0);
      }
      return indexedLine(sg, dx, dy, len, d0);
    };
  }
  return { islandPts, point, arcGap, lineSamples };
}

/** Arc/circle second-channel record (secondchannelrecord
 * §4.2, v426arcsecondchannel): the narrowest outer
 * arc/circle segment that is not the proving wall, as
 * { gap, face, clip: null } for islands[].wall_gap2_* —
 * the tangent segment at its attaining point (the
 * arcwallface form, clip-less: a whole-arc step edge can
 * rescue it and stored fields cannot rule that out, so the
 * estimator's face guard alone decides). The line second
 * channel is v426secondchannelrecord's (DONE awaiting
 * cohort merge, not in this base): when a non-proving,
 * non-collinear line face attaining at an interior point is
 * narrower than the arc channel, this emits null and the
 * line record wins at stack, byte-identical. A second
 * sub-dia arc channel clips while a sibling step edge
 * rescues the proving channel (north arc gap 5.731 + east
 * line gap 5.5 rescued east: flies 0, est 23.694 phantom;
 * arc-gap-10.169 twin flies 36, identical first record).
 * When the proving wall is itself an arc/circle, the first
 * attaining curved segment is the proving wall and is
 * excluded; a tied second curved segment still records.
 * The gap is the sampled segment distance (islandWallGapMm
 * on the single segment); emitted exact like
 * wall_gap_mm (V4.26 notchwallgapexact). Null when no
 * curved segment stands
 * second (rect/circle host) or its tangent face cannot be
 * named: the estimator prices as today. */
export function islandWallGapSecondArcMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): {
  gap: number;
  face: [number, number, number, number];
  clip: null;
} | null {
  const provingGap = islandWallGapMm(outerSegs, islandSegs);
  if (!Number.isFinite(provingGap)) return null;
  const provingLine = islandWallGapFaceSeg(outerSegs, islandSegs);
  // Exact AABB index over the per-arc + inline halves
  // when the exact query counts clear the few/small
  // thresholds; null per half keeps that half's
  // verbatim scan (v426secondarcdisttree).
  const distIndex = secondArcDistTree(outerSegs, islandSegs, provingLine);
  let best: { index: number; d: number } | null = null;
  let provingArcSkipped = false;
  for (let index = 0; index < outerSegs.length; index++) {
    const sg = outerSegs[index]!;
    if (sg.kind !== "arc" && sg.kind !== "circle") continue;
    if (!(sg.r > 0) || !Number.isFinite(sg.r)) continue;
    const d = distIndex.arcGap !== null
      ? distIndex.arcGap(sg)
      : islandWallGapMm([sg], islandSegs);
    if (!Number.isFinite(d)) continue;
    if (
      provingLine === null && !provingArcSkipped &&
      d <= provingGap + 0.001
    ) {
      provingArcSkipped = true;
      continue;
    }
    if (best === null || d < best.d - 1e-9) best = { index, d };
  }
  if (best === null) return null;
  // A narrower interior-attaining line second channel is
  // secondchannelrecord's record, not this one.
  const islandPts = distIndex.islandPts;
  for (let index = 0; index < outerSegs.length; index++) {
    const sg = outerSegs[index]!;
    if (sg.kind !== "line") continue;
    if (provingLine !== null && index === provingLine.index) continue;
    const dx = sg.p2.x - sg.p1.x;
    const dy = sg.p2.y - sg.p1.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) continue;
    if (provingLine !== null) {
      const [ax, ay, bx, by] = provingLine.face;
      const pdx = bx - ax;
      const pdy = by - ay;
      const plen = Math.hypot(pdx, pdy);
      if (plen > 0) {
        const cross = (px: number, py: number) =>
          Math.abs((px - ax) * pdy - (py - ay) * pdx) / plen;
        if (cross(sg.p1.x, sg.p1.y) <= 0.002 &&
            cross(sg.p2.x, sg.p2.y) <= 0.002) continue;
      }
    }
    let d = distIndex.point !== null
      ? Math.min(
          distIndex.point(sg.p1.x, sg.p1.y),
          distIndex.point(sg.p2.x, sg.p2.y),
        )
      : Math.min(
          distToClassSegs(sg.p1.x, sg.p1.y, islandSegs),
          distToClassSegs(sg.p2.x, sg.p2.y, islandSegs),
        );
    let interior: boolean;
    if (distIndex.lineSamples !== null) {
      const r = distIndex.lineSamples(sg, dx, dy, len, d);
      d = r.d;
      interior = r.interior;
    } else {
      const samples: { tMm: number; dist: number }[] = [];
      for (const pt of islandPts) {
        const tRaw = ((pt.x - sg.p1.x) * dx + (pt.y - sg.p1.y) * dy) / (len * len);
        const t = Math.max(0, Math.min(1, tRaw));
        const dist = Math.hypot(pt.x - (sg.p1.x + t * dx), pt.y - (sg.p1.y + t * dy));
        samples.push({ tMm: tRaw * len, dist });
        d = Math.min(d, dist);
      }
      interior = samples.some(
        (sm) => sm.tMm >= 0.002 && sm.tMm <= len - 0.002 && sm.dist <= d + 0.0015,
      );
    }
    if (interior && d < best.d - 0.001) return null;
  }
  const face = islandWallGapTangentFaceMm(outerSegs, islandSegs, {
    index: best.index,
    gap: best.d,
  });
  if (face === null) return null;
  return { gap: best.d, face, clip: null };
}

/** Third-channel record (v426thirdchannel,
 * secondchannelrecord §4.1): the narrowest outer LINE face
 * that is neither the proving face nor the second channel
 * (the narrowest non-proving, non-collinear face —
 * v426secondchannelrecord's wall_gap2_* pick, recomputed
 * here so the third ranking excludes exactly the face that
 * slice records; composition at stack, no duplicate record)
 * and not collinear with either (a collinear continuation is
 * the same channel; its shortened step interval would invent
 * a transition at the split), as { gap, face, clip } for
 * islands[].wall_gap3_*. A third sub-dia channel clips while
 * sibling step edges rescue both recorded channels — notch
 * host east 6 / south 6 rescued, west tab 6.2 to the notch
 * face flies 0 vs legit third-gap-10 twin 50 with an
 * identical first record — and no stored field named it.
 * Endpoint-only attainments whose neighbouring segment
 * attains at least as close are skipped: that distance is
 * the neighbour's corner, not this segment's channel. Ties
 * go to the longer segment, as the proving face. The gap is
 * the sampled segment distance (an over-estimate of the true
 * channel width, so a recorded gap under dia - 0.01 proves
 * the true channel narrower); emitted exact like
 * wall_gap_mm (V4.26 notchwallgapexact). Null when the
 * outer loop has no
 * third line face (a circle host): the estimator prices as
 * today. */
export function islandWallGapThirdMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): {
  gap: number;
  face: [number, number, number, number];
  clip: [number, number, number, number] | null;
} | null {
  const proving = islandWallGapFaceSeg(outerSegs, islandSegs);
  const dists = islandLineFaceDistances(outerSegs, islandSegs);
  const byIndex = new Map(dists.map((c) => [c.index, c]));
  const nSegs = outerSegs.length;
  const collinearWith = (
    ref: [number, number, number, number] | null,
    face: [number, number, number, number],
  ): boolean => {
    if (ref === null) return false;
    const [ax, ay, bx, by] = ref;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) return false;
    const cross = (px: number, py: number) =>
      Math.abs((px - ax) * dy - (py - ay) * dx) / len;
    return cross(face[0], face[1]) <= 0.002 && cross(face[2], face[3]) <= 0.002;
  };
  const pick = (
    excluded: { index: number; face: [number, number, number, number] }[],
  ): (typeof dists)[number] | null => {
    let best: (typeof dists)[number] | null = null;
    for (const cand of dists) {
      if (excluded.some((e) => cand.index === e.index)) continue;
      if (excluded.some((e) => collinearWith(e.face, cand.face))) continue;
      if (!cand.interior) {
        const prev = byIndex.get((cand.index - 1 + nSegs) % nSegs);
        const next = byIndex.get((cand.index + 1) % nSegs);
        if (
          (prev !== undefined && prev.d <= cand.d + 0.001) ||
          (next !== undefined && next.d <= cand.d + 0.001)
        ) continue;
      }
      if (
        best === null || cand.d < best.d - 1e-9 ||
        (Math.abs(cand.d - best.d) <= 1e-9 && cand.len > best.len)
      ) {
        best = cand;
      }
    }
    return best;
  };
  const excluded: { index: number; face: [number, number, number, number] }[] =
    proving !== null ? [{ index: proving.index, face: proving.face }] : [];
  const second = pick(excluded);
  if (second !== null) excluded.push({ index: second.index, face: second.face });
  const best = pick(excluded);
  if (best === null || !Number.isFinite(best.d)) return null;
  const found: FoundFace = { index: best.index, gap: best.d, face: best.face };
  return {
    gap: best.d,
    face: best.face,
    clip: islandWallGapClipForMm(outerSegs, islandSegs, found) ??
      islandWallGapArcClipForMm(outerSegs, islandSegs, found),
  };
}

/** Shared-step record for the proving face
 * (loopislandstepedge §4.1, v426sharedsteprecord), as
 * islands[].shared_step_mm proven (segment, extent,
 * other_gap) pairs, or null when no deeper region shares
 * the face. A deeper region is a deeper pocket's outline
 * minus its inner wires (the generator's stepDeeperRegions
 * containment); the shared segment is the largest portion
 * of the proving face lying on a region boundary (outer or
 * inner wire — the annular form), and the extent at a
 * point of it is the ray distance outward (away from the
 * island) to the region's far wall, capped at 20 mm —
 * the F13 overcut depth cap at that point. Pairs are
 * emitted at several insets from the shared segment's
 * ends with the minimum extent over each inset segment
 * (less 0.1 mm sampling slack, rounded down; sampled on
 * a <=0.25 mm grid plus just inside every region-vertex
 * projection onto the face (extent is piecewise-linear
 * in face parameter between vertex projections, so a
 * sibling island notch narrower than the grid spacing
 * dipping between grid points is seen at its edges,
 * v426stepextentsample) plus every cross-region
 * extent-line crossing (the best-of-regions extent is a
 * max of piecewise-linear region extents, so its segment
 * minimum can sit at a crossing of two regions' far
 * walls between grid points, overstated by slope x phase
 * beyond the slack for steep walls,
 * v426extentcrossdip): a triangle
 * sibling's extent grows away from the ends, a rect
 * sibling's span is the constraint, and the planner's
 * diameter is unknown here — no single pair serves every
 * finish. Dominated pairs (shorter segment, no more
 * extent) are dropped. other_gap is the island's gap to
 * every outer segment except the proving face, rounded
 * down — the planner requires it clear of the finish
 * diameter so no second channel clips. A pentagon sibling
 * point-touching the face shares no segment and emits
 * nothing; profile siblings are not classifier regions
 * (their outlines are not pocket records) and emit
 * nothing — the planner still reads a stored record
 * beside a profile. */
export interface SharedStepRegion {
  poly: Pt[];
  innerPolys: Pt[][];
}
export function islandSharedStepMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
  regions: SharedStepRegion[],
): [number, number, number, number, number, number][] | null {
  const found = islandWallGapFaceSeg(outerSegs, islandSegs);
  if (found === null || regions.length === 0) return null;
  const { index, face } = found;
  const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
  if (!(faceLen > 0.1)) return null;
  const u = { x: (face[2] - face[0]) / faceLen, y: (face[3] - face[1]) / faceLen };
  // Outward normal: away from the island centre.
  const islPts: Pt[] = [];
  for (const sg of islandSegs) {
    if (sg.kind === "line") islPts.push(sg.p1, sg.p2);
    else if (sg.kind === "poly") islPts.push(...sg.pts);
    else islPts.push(sg.c);
  }
  if (!islPts.length) return null;
  const islCx = islPts.reduce((sum, pt) => sum + pt.x, 0) / islPts.length;
  const islCy = islPts.reduce((sum, pt) => sum + pt.y, 0) / islPts.length;
  let n = { x: -u.y, y: u.x };
  const midX = (face[0] + face[2]) / 2;
  const midY = (face[1] + face[3]) / 2;
  if ((midX - islCx) * n.x + (midY - islCy) * n.y < 0) n = { x: -n.x, y: -n.y };
  const otherRaw = islandWallGapMm(
    outerSegs.filter((_, i) => i !== index), islandSegs,
  );
  // Exact other_gap (V4.26 wallgapcompanions: the 3 dp
  // floor refused a rescue whose other channel sat in
  // [dia - 0.01, dia - 0.01 + 0.001) at a general dia).
  const otherGap = Number.isFinite(otherRaw)
    ? Math.min(9999, otherRaw)
    : 9999;
  // Shared intervals: region boundary edges collinear with
  // the face (both endpoints within the generator's 0.02 mm
  // boundary tolerance of its line), projected onto it.
  const intervals: [number, number][] = [];
  const polysOf = (r: SharedStepRegion) => [r.poly, ...r.innerPolys];
  for (const region of regions) {
    for (const poly of polysOf(region)) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        const perp = (pt: Pt) =>
          Math.abs((pt.x - face[0]) * -u.y + (pt.y - face[1]) * u.x);
        if (perp(a) > 0.02 || perp(b) > 0.02) continue;
        const proj = (pt: Pt) =>
          (pt.x - face[0]) * u.x + (pt.y - face[1]) * u.y;
        const lo = Math.max(0, Math.min(proj(a), proj(b)));
        const hi = Math.min(faceLen, Math.max(proj(a), proj(b)));
        if (hi - lo > 0.02) intervals.push([lo, hi]);
      }
    }
  }
  if (!intervals.length) return null;
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1] + 0.05) last[1] = Math.max(last[1], iv[1]);
    else merged.push([...iv]);
  }
  merged.sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
  const [segA, segB] = merged[0]!;
  if (segB - segA <= 0.1) return null;
  // Extent at face parameter t: ray outward from the face
  // point, first exit from a region whose boundary the
  // point lies on (outer minus inner wires), best region.
  const CAP = 20;
  const extentAt = (t: number): number => {
    const px = face[0] + u.x * t;
    const py = face[1] + u.y * t;
    let best = 0;
    for (const region of regions) {
      const onBoundary = polysOf(region).some(
        (poly) => poly.length > 2 && distToPolyBoundary(px, py, poly) <= 0.02,
      );
      if (!onBoundary) continue;
      const crit: number[] = [0, CAP];
      for (const poly of polysOf(region)) {
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i]!;
          const b = poly[(i + 1) % poly.length]!;
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const det = n.x * -ey - n.y * -ex;
          if (Math.abs(det) < 1e-12) continue;
          const rhsX = a.x - px;
          const rhsY = a.y - py;
          const sRay = (rhsX * -ey - rhsY * -ex) / det;
          const sEdge = (n.x * rhsY - n.y * rhsX) / det;
          if (sRay > 0.001 && sRay < CAP && sEdge >= 0 && sEdge <= 1) {
            crit.push(sRay);
          }
        }
      }
      crit.sort((a, b) => a - b);
      let extent = CAP;
      for (let i = 0; i + 1 < crit.length; i++) {
        const mid = (crit[i]! + crit[i + 1]!) / 2;
        const qx = px + n.x * mid;
        const qy = py + n.y * mid;
        const inside = pointInPolygon(qx, qy, region.poly) &&
          !region.innerPolys.some(
            (poly) => poly.length > 2 && pointInPolygon(qx, qy, poly),
          );
        if (!inside) { extent = crit[i]!; break; }
      }
      best = Math.max(best, extent);
    }
    return best;
  };
  // Critical face parameters: projections of region
  // vertices in the extent band (outward distance within
  // the cap). Extent is piecewise-linear in face parameter
  // between vertex projections, so its minimum over an
  // inset segment is at a segment end or just inside a
  // vertex projection — a sibling island notch narrower
  // than the 0.25 grid dipping between grid points
  // (extent 19.9 emitted vs true 2, census
  // v426stepextentsample) is sampled at its edges. The
  // grid stays as backstop (multi-region extent crossings
  // between critical points). Non-finite vertices project
  // to NaN and are filtered by the range checks.
  const critT: number[] = [];
  for (const region of regions) {
    for (const poly of polysOf(region)) {
      for (const pt of poly) {
        const t = (pt.x - face[0]) * u.x + (pt.y - face[1]) * u.y;
        const s = (pt.x - face[0]) * n.x + (pt.y - face[1]) * n.y;
        if (t > segA && t < segB && s >= -0.02 && s <= CAP) {
          critT.push(t);
        }
      }
    }
  }
  critT.sort((x, y) => x - y);
  // Thin dense vertex runs (spline-approximated wires) to
  // at most ~512 critical points over the segment: each
  // sample costs an extentAt over every region edge, and
  // a 2000-vertex inner wire otherwise multiplies the
  // grid cost ~7x (1.6 s -> 10.5 s measured). Sparse
  // forms (the notch census) are unthinned; a dip vertex
  // skipped in a dense run is within one thinning spacing
  // of a kept sample.
  const critSpacing = (segB - segA) / 512;
  const critThinned: number[] = [];
  for (const t of critT) {
    if (!critThinned.length ||
      t - critThinned[critThinned.length - 1]! > critSpacing) {
      critThinned.push(t);
    }
  }
  // Critical face parameters: crossings of extent lines
  // from different regions. Each region's extent is
  // piecewise-linear in face parameter (its far-wall edge
  // lines), so the best-of-regions extent — a max of
  // linears between breakpoints — attains its minimum over
  // an inset segment at a segment end, a breakpoint, or a
  // cross-region line crossing. Two steep far walls
  // crossing between grid points dip below every grid
  // sample by slope x phase (slope 8: pair extent 4.9
  // emitted vs true 3.9, census v426extentcrossdip), past
  // the 0.1 slack. Sample extentAt at each crossing of an
  // edge line from one region with an edge line from
  // another (both edges spanning the crossing parameter,
  // extent within the cap); extentAt is exact at a point,
  // so extra samples only move the sampled min toward the
  // true min. The grid stays as backstop. Non-finite
  // vertices make non-finite lines and are filtered by
  // the range checks.
  const edgeLines: {
    region: number; t1: number; s1: number;
    slope: number; lo: number; hi: number;
  }[] = [];
  regions.forEach((region, regionIndex) => {
    for (const poly of polysOf(region)) {
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        const t1 = (a.x - face[0]) * u.x + (a.y - face[1]) * u.y;
        const s1 = (a.x - face[0]) * n.x + (a.y - face[1]) * n.y;
        const t2 = (b.x - face[0]) * u.x + (b.y - face[1]) * u.y;
        const s2 = (b.x - face[0]) * n.x + (b.y - face[1]) * n.y;
        if (!Number.isFinite(t1 + s1 + t2 + s2)) continue;
        if (Math.abs(t2 - t1) < 1e-9) continue;
        const lo = Math.min(t1, t2);
        const hi = Math.max(t1, t2);
        if (hi < segA || lo > segB) continue;
        if (Math.max(s1, s2) < 0 || Math.min(s1, s2) > CAP) continue;
        edgeLines.push({
          region: regionIndex, t1, s1,
          slope: (s2 - s1) / (t2 - t1), lo, hi,
        });
      }
    }
  });
  const crossT: number[] = [];
  for (let i = 0; i < edgeLines.length; i++) {
    const e1 = edgeLines[i]!;
    for (let j = i + 1; j < edgeLines.length; j++) {
      const e2 = edgeLines[j]!;
      if (e1.region === e2.region) continue;
      const dm = e1.slope - e2.slope;
      if (Math.abs(dm) < 1e-12) continue;
      const t = (e2.s1 - e2.slope * e2.t1 -
        (e1.s1 - e1.slope * e1.t1)) / dm;
      if (t < segA || t > segB) continue;
      if (t < e1.lo || t > e1.hi || t < e2.lo || t > e2.hi) continue;
      const s = e1.s1 + e1.slope * (t - e1.t1);
      if (s < 0 || s > CAP) continue;
      crossT.push(t);
    }
  }
  crossT.sort((x, y) => x - y);
  // Thin dense crossing runs (spline-approximated wires
  // in several regions) to at most ~512 samples over the
  // segment: each sample costs an extentAt over every
  // region edge. Sparse forms (the crossing census) are
  // unthinned; a crossing skipped in a dense run is
  // within one thinning spacing of a kept sample.
  const crossSpacing = (segB - segA) / 512;
  const crossThinned: number[] = [];
  for (const t of crossT) {
    if (!crossThinned.length ||
      t - crossThinned[crossThinned.length - 1]! > crossSpacing) {
      crossThinned.push(t);
    }
  }
  const pairs: {
    a: number; b: number; extent: number;
    pair: [number, number, number, number, number, number];
  }[] = [];
  for (const inset of [0, 0.5, 1, 2, 4, 8, 16]) {
    const a = segA + inset;
    const b = segB - inset;
    if (b - a <= 0.1) continue;
    let minExtent = Infinity;
    const steps = Math.max(1, Math.ceil((b - a) / 0.25));
    for (let i = 0; i <= steps; i++) {
      minExtent = Math.min(minExtent, extentAt(a + ((b - a) * i) / steps));
    }
    for (const t of critThinned) {
      if (t <= a || t >= b) continue;
      minExtent = Math.min(
        minExtent,
        extentAt(Math.max(a, t - 1e-5)),
        extentAt(Math.min(b, t + 1e-5)),
      );
    }
    for (const t of crossThinned) {
      if (t <= a || t >= b) continue;
      minExtent = Math.min(minExtent, extentAt(t));
    }
    // Exact extent/endpoints (V4.26 wallgapcompanions);
    // the -0.1 sampling slack stands, only the 3 dp floor
    // goes (it refused extents in the 0.001 band above
    // the planner's dia - 0.01 - gap + 0.001 threshold).
    const extent = minExtent - 0.1;
    if (!(extent > 0.02)) continue;
    const exact = (v: number) => (v === 0 ? 0 : v);
    pairs.push({
      a, b, extent,
      pair: [
        exact(face[0] + u.x * a), exact(face[1] + u.y * a),
        exact(face[0] + u.x * b), exact(face[1] + u.y * b),
        extent, otherGap,
      ],
    });
  }
  const kept = pairs.filter((p) => !pairs.some((q) =>
    q !== p && q.a <= p.a + 1e-9 && q.b >= p.b - 1e-9 &&
    q.extent >= p.extent));
  return kept.length ? kept.map((p) => p.pair) : null;
}

/** Proving line face + other-channel gap for the
 * shared-step record (v426profilesteprecord): the face
 * segment attaining islandWallGapMm and the island's gap
 * to every OTHER outer segment, rounded down — the
 * planner requires other_gap clear of the finish dia so
 * no second channel clips. Null when no line face attains
 * the gap (arc/tangent proving wall: clip-less, the
 * record shape cannot prove it — emission stays off). */
export function islandWallGapFaceOtherMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): { face: [number, number, number, number]; otherGapMm: number } | null {
  const found = islandWallGapFaceSeg(outerSegs, islandSegs);
  if (found === null) return null;
  const otherRaw = islandWallGapMm(
    outerSegs.filter((_, i) => i !== found.index), islandSegs,
  );
  return {
    face: found.face,
    otherGapMm: Number.isFinite(otherRaw)
      ? Math.min(9999, otherRaw)
      : 9999,
  };
}

export function islandWallGapClipMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): [number, number, number, number] | null {
  const found = islandWallGapFaceSeg(outerSegs, islandSegs);
  return found === null ? null : islandWallGapClipForMm(outerSegs, islandSegs, found);
}

export function islandWallGapArcClipMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): [number, number, number, number] | null {
  const found = islandWallGapFaceSeg(outerSegs, islandSegs);
  return found === null ? null : islandWallGapArcClipForMm(outerSegs, islandSegs, found);
}

/** Second-channel record (v426secondchannelrecord,
 * stepcornerchannel §4.1/§4.2/§4.5): the narrowest outer
 * LINE face that is not the proving face and not collinear
 * with it (a collinear continuation is the same channel; its
 * shortened step interval would invent a transition at the
 * split), as { gap, face, clip } for islands[].wall_gap2_*.
 * A second sub-dia channel clips while a sibling step edge
 * rescues the proving channel — partial-share south sibling
 * at gaps 6/6 (flies 0, first-face record identical to the
 * full-share legit form flying 38) and the non-rect notch
 * west channel (flies 0, legit twin west gap 10 flies 48,
 * identical first record) — and no stored field named it.
 * Endpoint-only attainments whose neighbouring segment
 * attains at least as close are skipped: that distance is
 * the neighbour's corner, not this segment's channel (the
 * notch-top face attains 5.5 only at the notch face's
 * endpoint). Ties go to the longer segment, as the proving
 * face. The gap is the sampled segment distance (an
 * over-estimate of the true channel width, so a recorded
 * gap under dia - 0.01 proves the true channel narrower);
 * emitted exact like wall_gap_mm (V4.26
 * notchwallgapexact). Null
 * when the outer loop has no second line face (a circle
 * host): the estimator prices as today. */
export function islandWallGapSecondMm(
  outerSegs: ClassSeg[],
  islandSegs: ClassSeg[],
): {
  gap: number;
  face: [number, number, number, number];
  clip: [number, number, number, number] | null;
} | null {
  const proving = islandWallGapFaceSeg(outerSegs, islandSegs);
  const dists = islandLineFaceDistances(outerSegs, islandSegs);
  const byIndex = new Map(dists.map((c) => [c.index, c]));
  const nSegs = outerSegs.length;
  const collinearWithProving = (face: [number, number, number, number]): boolean => {
    if (proving === null) return false;
    const [ax, ay, bx, by] = proving.face;
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) return false;
    const cross = (px: number, py: number) =>
      Math.abs((px - ax) * dy - (py - ay) * dx) / len;
    return cross(face[0], face[1]) <= 0.002 && cross(face[2], face[3]) <= 0.002;
  };
  let best: (typeof dists)[number] | null = null;
  for (const cand of dists) {
    if (proving !== null && cand.index === proving.index) continue;
    if (collinearWithProving(cand.face)) continue;
    if (!cand.interior) {
      const prev = byIndex.get((cand.index - 1 + nSegs) % nSegs);
      const next = byIndex.get((cand.index + 1) % nSegs);
      if (
        (prev !== undefined && prev.d <= cand.d + 0.001) ||
        (next !== undefined && next.d <= cand.d + 0.001)
      ) continue;
    }
    if (
      best === null || cand.d < best.d - 1e-9 ||
      (Math.abs(cand.d - best.d) <= 1e-9 && cand.len > best.len)
    ) {
      best = cand;
    }
  }
  if (best === null || !Number.isFinite(best.d)) return null;
  const found: FoundFace = { index: best.index, gap: best.d, face: best.face };
  return {
    gap: best.d,
    face: best.face,
    clip: islandWallGapClipForMm(outerSegs, islandSegs, found) ??
      islandWallGapArcClipForMm(outerSegs, islandSegs, found),
  };
}

/** The shared-step region one deeper sibling contributes
 * (v426sharedstepfillet, childfilletexpand §4.4): the
 * generator's stepDeeperRegions reads the sibling's layer
 * loops, and a floor-filleted sibling's layer carries the
 * V4.17 fillet-expanded WALL outline (outer) with island
 * outlines shrunk to their walls (v427bullnoseislandbase;
 * the caller passes those innerPolys) — so the region
 * measured here is the expanded outer poly with the island
 * wall polys, not the floor poly. filletRc is the OUTER
 * boundary's radius only.
 * A filleted sibling whose wall shares the proving face
 * (floor edge inset filletRc from it) previously skipped
 * outright and emitted no pair. Fillet-less (or a hostile
 * radius) is identity — same refs, byte-identical regions.
 * A filleted outline the offsetter cannot expand (spline)
 * returns null: the sibling keeps skipping, never admitted
 * on an unproven outline. */
export function sharedStepSiblingRegion(
  segs: ClassSeg[],
  poly: Pt[],
  innerPolys: Pt[][],
  filletRc: number | undefined | null,
): SharedStepRegion | null {
  if (filletRc === undefined || filletRc === null ||
      !(filletRc > 0) || !Number.isFinite(filletRc)) {
    return { poly, innerPolys };
  }
  const expanded = expandPocketOutline(segs, poly, filletRc);
  if (!expanded) return null;
  return { poly: expanded.poly, innerPolys };
}

/** The island contour fields (v426islandsteinerconcave):
 * contour_factor is the exact outward-offset factor F of
 * offsetLoop(island, +d) — length perim + F*d, the
 * outerContourPerim form F = sharp + round - 2B + arcSweep
 * from contourFactors (B the 2*tan(theta/2) sum over the
 * convex line-line joins), capped at 2*pi (a convex island
 * reads 2*pi, the Steiner form; concave corners read less —
 * U-notch 5.425, plus 4.566). contour_max_mm is the smallest
 * proven-null outward offset (loopOutwardMaxMm bisection,
 * ceil 3 dp, 9999 never-vanishes): a notch narrower than 2d
 * vanishes the contour and the generator skips it whole.
 * A circle/poly outline the offsetter cannot carry as
 * segments reads 9999 (a circle never vanishes outward; a
 * poly prices as today, never invented). A non-finite factor
 * (hairpin turn arithmetic) reads 2*pi, the Steiner price. */
/** Facing inward vanish offset (v426islandchannelrecord,
 * nonrecttrimrecord §4.5): smallest proven-null
 * offsetLoop(outline, -d, {join:"round"}) — the facing
 * contour's own call — when it precedes the bbox
 * min-side vanish estFacing already prices, else
 * undefined (rect/circle collapse at min-side/2, the
 * priced vanish; emitting it would churn parity for no
 * price move). Bisected on offsetLoop itself
 * (loopInwardMaxMm), rounded UP to 3 dp like the island
 * contour_max_mm. A circle/poly outline the offsetter
 * cannot carry as segments reads undefined (prices as
 * today, never invented). See job.ts
 * contour_inward_max_mm. */
export function facingContourInwardMaxMm(
  segs: ClassSeg[],
  poly: Pt[],
): number | undefined {
  if (!segs.length || !poly.length) return undefined;
  const geom = classSegsToGeomSegs(segs, poly);
  if (!geom) return undefined;
  const xs = poly.map((pt) => pt.x);
  const ys = poly.map((pt) => pt.y);
  const minSide = Math.min(
    Math.max(...xs) - Math.min(...xs),
    Math.max(...ys) - Math.min(...ys),
  );
  if (!(minSide > 0)) return undefined;
  const max = loopInwardMaxMm({ layer: "", segs: geom, closed: true }, poly);
  if (!Number.isFinite(max)) return undefined;
  const ceil = Math.ceil(max * 1000) / 1000;
  return ceil < minSide / 2 ? ceil : undefined;
}

export function islandContourFields(
  segs: ClassSeg[],
  poly: Pt[],
): {
  contour_factor: number;
  contour_max_mm: number;
  short_segments?: number[];
  contour_shallow_excursions?: [number, number][];
  contour_bands_mm?: [number, number][];
} {
  const f = contourFactors(segs);
  const b = f.roundJoins.reduce((a, [t]) => a + 2 * Math.tan(t / 2), 0);
  const arcSweep = f.arcs.reduce((a, [sweep]) => a + sweep, 0);
  const raw = f.sharp + f.round - 2 * b + arcSweep;
  const factor = Number.isFinite(raw) ? Math.min(raw, 2 * Math.PI) : 2 * Math.PI;
  const polyMax = islandContourMaxMm(segs, poly);
  const geom = polyMax === null ? classSegsToGeomSegs(segs, poly) : null;
  const max = polyMax !== null ? polyMax : geom ? loopOutwardMaxMm({ layer: "", segs: geom, closed: true }, poly) : Infinity;
  // Shallow rectangular excursions (v426islandchannel-
  // record): notch and tab alike fly (4-pi)d over the
  // factor once d > height. Emitted only when reachable
  // (height <= 12.7 and below the vanish offset); deep
  // channels carry no record.
  const shallow: [number, number][] = [...f.outerNotches, ...f.outerTabs]
    .filter(([w, h]) => w > 0 && h > 0 && h <= 12.7 && h < max)
    .map(([w, h]) => [pyRound(w, 3), pyRound(h, 3)] as [number, number]);
  // Composition dedupe (islandshortseg): the excursion's
  // two sides are also mixed short segments; drop that
  // pair per emitted excursion so (4-pi)d charges once.
  const shortSegs = f.islandShortSegments.map((r) => pyRound(r, 3));
  for (const [, h] of shallow) {
    for (let k = 0; k < 2; k++) {
      const idx = shortSegs.findIndex((r) => Math.abs(r - h) <= 0.001);
      if (idx >= 0) shortSegs.splice(idx, 1);
    }
  }
  // Forming intervals above the first proven null, emitted
  // only when detected — monotone/never-vanish islands stay
  // byte-identical. Poly chord-loop path: v426polyislandbands
  // (islandContourBandsMm, <=256-seg cost cap); line/arc geom
  // path: v426pinchbandrecord (pinched V-notch islands band
  // outward). Same field/function family, one emission site.
  const bands = polyMax !== null && polyMax < 9999
    ? islandContourBandsMm(segs, poly)
    : polyMax === null && geom && Number.isFinite(max)
      ? loopFormBandsMm({ layer: "", segs: geom, closed: true }, poly, 1, true)
    : [];
  return {
    contour_factor: pyRound(factor, 3),
    contour_max_mm: Number.isFinite(max) ? Math.ceil(max * 1000) / 1000 : 9999,
    ...(shortSegs.length ? { short_segments: shortSegs } : {}),
    ...(shallow.length ? { contour_shallow_excursions: shallow } : {}),
    ...(bands.length ? { contour_bands_mm: bands } : {}),
  };
}

/** Collapse band field (v426pinchbandrecord): forming
 * intervals above the loop's first proven null, emitted
 * only when form-after-null is detected so monotone records
 * stay byte-identical. */
function collapseBandsField(
  segs: ClassSeg[],
  poly: Pt[],
): { collapse_bands_mm?: [number, number][] } {
  const geom = classSegsToGeomSegs(segs, poly);
  if (!geom) return {};
  const bands = loopFormBandsMm({ layer: "", segs: geom, closed: true }, poly, -1);
  return bands.length ? { collapse_bands_mm: bands } : {};
}

/** Analytic inradius (mm) of a triangular pocket outline — r = A/s
 * (area over semiperimeter), exact and O(1) (V3's
 * _triangle_inradius, finding-6 (ii)). A triangle's inradius is
 * the ring-forming width, and the 0.1 mm grid is unnecessary for
 * it: the analytic value is exact, so it is measured at ANY bbox
 * size. The grid's bbox <= 200 mm^2 gate leaves large thin
 * triangles unmeasured, and the planner then admits a tool that
 * forms no ring — a 16x14 triangle (r 4.370) has EM12.70 admitted
 * via fit while the generator emits a degenerate centre loop.
 * Rounded DOWN to 3 decimals (floor), so it is an underestimate
 * like the grid and never admits a tool that cannot form a ring.
 * Returns null when the outline is not a triangle (not exactly 3
 * line segments) or is degenerate. */
export function triangleInradius(segs: ClassSeg[], poly: Pt[]): number | null {
  if (!segs || segs.length !== 3) return null;
  if (segs.some((s) => s.kind !== "line")) return null;
  if (!poly || !poly.length) return null;
  const area = Math.abs(polyArea(poly));
  const per = segsPerimeter(segs);
  if (area <= 0 || per <= 0) return null;
  return Math.floor(((2.0 * area) / per) * 1000.0) / 1000.0;
}

/** Exact pocket-inradius grid indexes
 * (v426pocketinradiusgridindex, curvedwitnessdisttree
 * 1f9c7880 §4.3): the 0.1 mm grid in pocketInradius pays
 * pointInPolygon O(poly) per cell plus distToClassSegs
 * O(items) per interior cell — both halves quadratic at
 * dense outlines, so both index at this one site (indexing
 * only dist leaves the inside residual dominant). Keep-all:
 * every cell still runs in the original order — only the
 * two scans are indexed. Dist: one AABB tree over the
 * flattened items (poly chains become their subsegments,
 * arcs get their tight endpoint/cardinal bbox); a node is
 * pruned only when its bbox distance clears the best exact
 * distance by a rounding margin (admitted |coord|, r
 * <= 1e7), leaf distances are the verbatim distToClassSegs
 * expressions, min order-free => identical d. Inside:
 * y-bucketed edges — an edge toggles pointInPolygon only
 * when py lies in [min(yi, yj), max(yi, yj)) exactly
 * (yi > py !== yj > py), long edges ride an always list,
 * the toggle expression is verbatim (incl. the +1e-12
 * denominator) and parity is xor order-free => identical
 * inside. Allocation-lean (kernel_alloc_lean): one build
 * per half, scalar per cell, reused dist stack.
 * Verbatim fallback per half independently: few cells,
 * few items/poly (few/small index that doesn't pay is
 * dead), any non-finite or huge coord/r/angle, negative
 * radius, huge/non-finite query, py outside the poly
 * y-range. Guard grids keep-all and the wallgap /
 * witnessdist / tangentface / curvedwitness dist sites
 * are untouched; at stack keep ONE AABB builder across
 * those helpers, keep each site's wiring/threshold. The
 * inradiusgridcap cell cap composes: it coarsens the
 * step over budget, this index sits inside the loop at
 * any step. */
function pocketInradiusDistTree(
  segs: ClassSeg[],
  cellCount: number,
): (px: number, py: number) => number {
  const verbatim = (px: number, py: number) =>
    distToClassSegs(px, py, segs);
  if (!(cellCount >= 256)) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  type Item = {
    seg: ClassSeg;
    minX: number; minY: number; maxX: number; maxY: number;
  };
  const items: Item[] = [];
  for (const sg of segs) {
    if (sg.kind === "line" || sg.kind === "poly") {
      const pts = sg.kind === "line" ? [sg.p1, sg.p2] : sg.pts;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i]!;
        const b = pts[i + 1]!;
        if (!ok(a.x) || !ok(a.y) || !ok(b.x) || !ok(b.y)) return verbatim;
        items.push({
          seg: { kind: "line", p1: a, p2: b },
          minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y),
          maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y),
        });
      }
    } else {
      if (!ok(sg.c.x) || !ok(sg.c.y) || !ok(sg.r) || sg.r < 0) return verbatim;
      const pad = 1e-7 + 1e-9 * sg.r;
      let minX = sg.c.x - sg.r, maxX = sg.c.x + sg.r;
      let minY = sg.c.y - sg.r, maxY = sg.c.y + sg.r;
      if (sg.kind === "arc") {
        if (!ok(sg.a0) || !ok(sg.a1)) return verbatim;
        const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
        minX = Infinity; minY = Infinity;
        maxX = -Infinity; maxY = -Infinity;
        const eat = (x: number, y: number) => {
          minX = Math.min(minX, x); maxX = Math.max(maxX, x);
          minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        };
        for (const a of [sg.a0, sg.a1]) {
          eat(sg.c.x + sg.r * Math.cos((a * Math.PI) / 180),
            sg.c.y + sg.r * Math.sin((a * Math.PI) / 180));
        }
        const cardinals: [number, number, number][] = [
          [0, sg.c.x + sg.r, sg.c.y], [90, sg.c.x, sg.c.y + sg.r],
          [180, sg.c.x - sg.r, sg.c.y], [270, sg.c.x, sg.c.y - sg.r],
        ];
        for (const [a, x, y] of cardinals) {
          if (pyMod(a - sg.a0, 360) <= sweep) eat(x, y);
        }
      }
      items.push({
        seg: sg,
        minX: minX - pad, minY: minY - pad,
        maxX: maxX + pad, maxY: maxY + pad,
      });
    }
  }
  if (items.length <= 64) return verbatim;
  type Node = {
    minX: number; minY: number; maxX: number; maxY: number;
    leaf: Item[] | null; left: Node | null; right: Node | null;
  };
  const build = (lo: number, hi: number): Node => {
    let minX = Infinity, minY = Infinity;
    let maxX = -Infinity, maxY = -Infinity;
    let cMinX = Infinity, cMinY = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity;
    for (let i = lo; i < hi; i++) {
      const it = items[i]!;
      minX = Math.min(minX, it.minX); maxX = Math.max(maxX, it.maxX);
      minY = Math.min(minY, it.minY); maxY = Math.max(maxY, it.maxY);
      const cx = (it.minX + it.maxX) / 2;
      const cy = (it.minY + it.maxY) / 2;
      cMinX = Math.min(cMinX, cx); cMaxX = Math.max(cMaxX, cx);
      cMinY = Math.min(cMinY, cy); cMaxY = Math.max(cMaxY, cy);
    }
    if (hi - lo <= 8) {
      return { minX, minY, maxX, maxY, leaf: items.slice(lo, hi), left: null, right: null };
    }
    const mid = (lo + hi) >> 1;
    if (cMaxX > cMinX || cMaxY > cMinY) {
      const byX = cMaxX - cMinX >= cMaxY - cMinY;
      const part = items.slice(lo, hi).sort((a, b) => byX
        ? (a.minX + a.maxX) - (b.minX + b.maxX)
        : (a.minY + a.maxY) - (b.minY + b.maxY));
      for (let i = 0; i < part.length; i++) items[lo + i] = part[i]!;
    }
    return {
      minX, minY, maxX, maxY, leaf: null,
      left: build(lo, mid), right: build(mid, hi),
    };
  };
  const root = build(0, items.length);
  const exact = (px: number, py: number, sg: ClassSeg): number => {
    if (sg.kind === "line") {
      const dx = sg.p2.x - sg.p1.x;
      const dy = sg.p2.y - sg.p1.y;
      const l2 = dx * dx + dy * dy;
      let t = l2 === 0 ? 0 : ((px - sg.p1.x) * dx + (py - sg.p1.y) * dy) / l2;
      t = Math.max(0, Math.min(1, t));
      return Math.hypot(px - (sg.p1.x + t * dx), py - (sg.p1.y + t * dy));
    }
    if (sg.kind === "arc") {
      const a = (Math.atan2(py - sg.c.y, px - sg.c.x) * 180) / Math.PI;
      const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
      if (pyMod(a - sg.a0, 360) <= sweep + 1e-9) {
        return Math.abs(Math.hypot(px - sg.c.x, py - sg.c.y) - sg.r);
      }
      const e0x = sg.c.x + sg.r * Math.cos((sg.a0 * Math.PI) / 180);
      const e0y = sg.c.y + sg.r * Math.sin((sg.a0 * Math.PI) / 180);
      const e1x = sg.c.x + sg.r * Math.cos((sg.a1 * Math.PI) / 180);
      const e1y = sg.c.y + sg.r * Math.sin((sg.a1 * Math.PI) / 180);
      return Math.min(Math.hypot(px - e0x, py - e0y), Math.hypot(px - e1x, py - e1y));
    }
    if (sg.kind === "circle") {
      return Math.abs(Math.hypot(px - sg.c.x, py - sg.c.y) - sg.r);
    }
    return distToClassSegs(px, py, [sg]);
  };
  const stack: Node[] = [];
  return (px: number, py: number) => {
    if (!ok(px) || !ok(py)) return verbatim(px, py);
    let best = Infinity;
    stack.length = 0;
    stack.push(root);
    while (stack.length) {
      const node = stack.pop()!;
      const dx = Math.max(node.minX - px, 0, px - node.maxX);
      const dy = Math.max(node.minY - py, 0, py - node.maxY);
      if (Math.hypot(dx, dy) >= best + 1e-7 + 1e-9 * best) continue;
      if (node.leaf) {
        for (const it of node.leaf) {
          best = Math.min(best, exact(px, py, it.seg));
        }
      } else {
        // Nearer child last so it pops first and tightens best.
        const l = node.left!;
        const r = node.right!;
        const lb = Math.hypot(
          Math.max(l.minX - px, 0, px - l.maxX),
          Math.max(l.minY - py, 0, py - l.maxY));
        const rb = Math.hypot(
          Math.max(r.minX - px, 0, px - r.maxX),
          Math.max(r.minY - py, 0, py - r.maxY));
        if (lb <= rb) {
          stack.push(r, l);
        } else {
          stack.push(l, r);
        }
      }
    }
    return best;
  };
}

function pocketInradiusInsideIndex(
  poly: Pt[],
  cellCount: number,
): (px: number, py: number) => boolean {
  const verbatim = (px: number, py: number) => pointInPolygon(px, py, poly);
  if (!(cellCount >= 256) || poly.length <= 64) return verbatim;
  const ok = (v: number) => Number.isFinite(v) && Math.abs(v) <= 1e7;
  let y0 = Infinity, y1 = -Infinity;
  for (const pt of poly) {
    if (!ok(pt.x) || !ok(pt.y)) return verbatim;
    y0 = Math.min(y0, pt.y);
    y1 = Math.max(y1, pt.y);
  }
  if (!(y1 > y0)) return verbatim;
  const nb = Math.min(256, Math.max(16, Math.ceil(Math.sqrt(poly.length) * 4)));
  const h = (y1 - y0) / nb;
  const buckets: number[][] = Array.from({ length: nb }, () => []);
  const always: number[] = [];
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const yi = poly[i]!.y;
    const yj = poly[(i + n - 1) % n]!.y;
    const lo = Math.min(yi, yj);
    const hi = Math.max(yi, yj);
    if (!(hi > lo)) continue;
    if (hi - lo > (y1 - y0) / 2) {
      always.push(i);
      continue;
    }
    const first = Math.max(0, Math.min(nb - 1, Math.floor((lo - y0) / h)));
    const last = Math.max(0, Math.min(nb - 1, Math.floor((hi - y0) / h)));
    for (let b = first; b <= last; b++) buckets[b]!.push(i);
  }
  // Toggle state hoisted: no per-cell closure (alloc-lean).
  let qx = 0, qy = 0, inside = false;
  const toggle = (i: number) => {
    const xi = poly[i]!.x;
    const yi = poly[i]!.y;
    const xj = poly[(i + n - 1) % n]!.x;
    const yj = poly[(i + n - 1) % n]!.y;
    if (yi > qy !== yj > qy && qx < ((xj - xi) * (qy - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  };
  return (px: number, py: number) => {
    if (!ok(px) || !(py >= y0 && py < y1)) return verbatim(px, py);
    qx = px;
    qy = py;
    inside = false;
    const b = Math.max(0, Math.min(nb - 1, Math.floor((py - y0) / h)));
    for (const i of buckets[b]!) toggle(i);
    for (const i of always) toggle(i);
    return inside;
  };
}

/** Mixed sharp/fillet tangential form
 * (v426tangmixexactwindow, tangarceexactwindow §4.3): a
 * convex loop of lines tangent to one incircle (radius
 * r <= 12.7, the largest plan toolR), each vertex either
 * sharp (line-line) or a fillet arc tangent to its two
 * neighbouring lines with radius < r, at least one of
 * each (all-fillet is tangarceexactwindow's form, all-sharp
 * the tangpoly predecessors'). The inset at wallOff == r
 * is the incenter point — the generator flies 0 lobes
 * there and 1 at r = wallOff +/- 0.001 (census tri/quad/
 * pent/hex mixed fillets), the fly/no-fly threshold in
 * |r-wallOff| exactly sqrt(1e-6/S), S = sum tan(gap/2)
 * over outward-normal gaps (the virtual sharp polygon's
 * perim/(2r)) — the offsetter's zero-area guard on the
 * inset, itself tangential. Returns the inradius, S, and
 * perim/(2r) for the estimator's exact-window proof, or
 * null for any other form (arc-arc chains, concave,
 * fillet >= r, wide inradius, hostile geometry). */
export function tangentialMixedMm(
  segs: ClassSeg[], poly: Pt[],
): { inradius: number; coeff: number; perimCoeff: number } | null {
  try {
    if (!segs || segs.length < 4) return null;
    if (!poly || !poly.length) return null;
    const geom = classSegsToGeomSegs(segs, poly);
    if (!geom) return null;
    const nLines = geom.filter((g) => g.kind === "line").length;
    const nArcs = geom.length - nLines;
    if (nLines < 3 || nLines > 64) return null;
    // Mixed form only: at least one fillet arc and at
    // least one sharp line-line vertex, no arc-arc chain.
    if (nArcs < 1 || nArcs >= nLines) return null;
    for (let i = 0; i < geom.length; i++) {
      if (geom[i]!.kind === "arc" && geom[(i + 1) % geom.length]!.kind === "arc") return null;
    }
    const ccw = polySignedArea(poly) > 0;
    const sgn = ccw ? 1 : -1;
    interface LineRec { nx: number; ny: number; d: number; p1: Pt; p2: Pt; len: number }
    const lines: LineRec[] = [];
    // Arc neighbours in geom order (line before / after).
    const arcs: { c: Pt; r: number; sweep: number; before: number; after: number }[] = [];
    let lineIdx = -1;
    for (let i = 0; i < geom.length; i++) {
      const g = geom[i]!;
      if (g.kind === "line") {
        lineIdx++;
        const dx = g.p2.x - g.p1.x, dy = g.p2.y - g.p1.y;
        const len = Math.hypot(dx, dy);
        if (!(len > 1e-9) || !Number.isFinite(len)) return null;
        const nx = (sgn * dy) / len, ny = (-sgn * dx) / len;
        lines.push({ nx, ny, d: nx * g.p1.x + ny * g.p1.y, p1: g.p1, p2: g.p2, len });
      } else {
        if (!(g.r > 0) || !Number.isFinite(g.r)) return null;
        let sweep = g.ccw ? g.a1 - g.a0 : g.a0 - g.a1;
        sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        if (!(sweep > 1e-9 && sweep < Math.PI)) return null;
        arcs.push({ c: g.c, r: g.r, sweep, before: lineIdx, after: (lineIdx + 1) % nLines });
      }
    }
    if (lines.length !== nLines || arcs.length !== nArcs) return null;
    if (arcs.some((a) => a.before < 0)) return null;
    // Incenter from three spread lines: n_i.O + r = d_i.
    const idx = [0, Math.floor(nLines / 2), nLines - 1];
    const [l0, l1, l2] = idx.map((i) => lines[i]!) as [LineRec, LineRec, LineRec];
    const a11 = l1.nx - l0.nx, a12 = l1.ny - l0.ny, b1 = l1.d - l0.d;
    const a21 = l2.nx - l0.nx, a22 = l2.ny - l0.ny, b2 = l2.d - l0.d;
    const det = a11 * a22 - a12 * a21;
    if (Math.abs(det) < 1e-9) return null;
    const ox = (b1 * a22 - b2 * a12) / det;
    const oy = (a11 * b2 - a21 * b1) / det;
    const r = l0.d - (l0.nx * ox + l0.ny * oy);
    if (!(r > 0 && r <= 12.7) || !Number.isFinite(r)) return null;
    // Every line tangent to the incircle, foot on segment;
    // normal angles strictly turning (convex).
    let coeff = 0;
    const angs = lines.map((l) => Math.atan2(l.ny, l.nx));
    for (let i = 0; i < nLines; i++) {
      const l = lines[i]!;
      if (Math.abs(l.nx * ox + l.ny * oy + r - l.d) > 1e-4) return null;
      const fx = ox + r * l.nx, fy = oy + r * l.ny;
      const t = ((fx - l.p1.x) * (l.p2.x - l.p1.x) + (fy - l.p1.y) * (l.p2.y - l.p1.y)) / (l.len * l.len);
      if (t < -1e-6 || t > 1 + 1e-6) return null;
      const gap = ((angs[(i + 1) % nLines]! - angs[i]!) * sgn % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
      if (!(gap > 1e-6 && gap < Math.PI)) return null;
      coeff += Math.tan(gap / 2);
    }
    // Every fillet arc tangent to its neighbouring lines
    // (distance from centre to each line == arc radius,
    // centre inside), radius < r so the inset coefficient
    // stays S (at d == r every fillet has vanished).
    for (const arc of arcs) {
      if (!(arc.r < r)) return null;
      for (const li of [arc.before, arc.after]) {
        const l = lines[li]!;
        const distIn = l.d - (l.nx * arc.c.x + l.ny * arc.c.y);
        if (Math.abs(distIn - arc.r) > 1e-4) return null;
      }
    }
    const perim = segsPerimeter(segs);
    if (!(perim > 0) || !Number.isFinite(perim)) return null;
    return { inradius: r, coeff, perimCoeff: perim / (2 * r) };
  } catch {
    return null;
  }
}

/** tangmix record fields (v426tangmixexactwindow), emitted
 * only on the mixed tangential form — absent otherwise, so
 * every other record stays byte-identical. Inradius at 9 dp
 * (the exact-window proof reads |r-wallOff| at 1e-4 scale),
 * coeffs at 6 dp. */
function tangMixFields(segs: ClassSeg[], poly: Pt[]): Record<string, number> {
  const hit = tangentialMixedMm(segs, poly);
  if (hit === null) return {};
  return {
    tangmix_inradius_mm: pyRound(hit.inradius, 9),
    tangmix_coeff: pyRound(hit.coeff, 6),
    tangmix_perim_coeff: pyRound(hit.perimCoeff, 6),
  };
}

/** Largest inscribed circle radius (mm) of a pocket outline — the
 * pole of inaccessibility (V3's _pocket_inradius, F14 mismatch,
 * Kookabus D49.00). The planner's width rules assume a
 * slot/rectangle, where the ring at wall offset toolR exists iff
 * toolR < min_width/2; a triangular pocket's inradius is far
 * smaller than min_width/2 (D49.00: a 1.5 x 1.5 triangle,
 * min_width 1.5, inradius 0.44), so a tool the width rules admit
 * (EM1.00 fits 1.5 mm) forms no ring and the generator skips it.
 * The inradius is the ring-forming width: the planner uses
 * 2*inradius as the effective width for the fit / overcut rules.
 * Measured by a 0.1 mm grid over the outline's bbox (max exact
 * distance to the true segments among interior cell centres) —
 * accurate to ~0.07 mm (the 0.1/sqrt(2) half-diagonal bound) and
 * an underestimate to within 0.001 mm (pyRound can overstate by at
 * most that, absorbed 70× by the 0.071 margin),
 * so it never admits a tool that cannot form a ring. Only called
 * for small non-rectangular outlines (the caller bounds the grid);
 * rectangles use min_width/2 exactly and need no grid. Returns
 * null when no interior sample is found.
 * Allocation-lean by construction (v426kernelalloclean, the
 * pinchloberecord §4.5 record): at most ~20k cells (200 mm^2
 * gate / 0.1 mm step) and scalar per cell — pointInPolygon and
 * distToClassSegs take (x, y), no point object is allocated
 * per cell. Classifier measurement between solids must stay
 * this lean: a 20k-cell allocating grid deterministically
 * deleted the OCCT kernel object on the next solid. */
export function pocketInradius(segs: ClassSeg[], poly: Pt[]): number | null {
  if (!poly || !poly.length) return null;
  const xs = poly.map((pt) => pt.x);
  const ys = poly.map((pt) => pt.y);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const y0 = Math.min(...ys);
  const y1 = Math.max(...ys);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  const step = 0.1;
  let best = 0.0;
  const nx = Math.floor((x1 - x0) / step);
  const ny = Math.floor((y1 - y0) / step);
  // Exact grid indexes (v426pocketinradiusgridindex): one
  // build per half shared by every cell; verbatim fallback
  // few/small/non-finite/huge per half.
  const cellCount = (nx + 1) * (ny + 1);
  const inside = pocketInradiusInsideIndex(poly, cellCount);
  const distSegs = pocketInradiusDistTree(segs, cellCount);
  for (let i = 0; i <= nx; i++) {
    let x = x0 + (i + 0.5) * step;
    if (x > x1) x = x1 - 1e-9;
    for (let j = 0; j <= ny; j++) {
      let y = y0 + (j + 0.5) * step;
      if (y > y1) y = y1 - 1e-9;
      if (!inside(x, y)) continue;
      const d = distSegs(x, y);
      if (d > best) best = d;
    }
  }
  return best > 0 ? pyRound(best, 3) : null;
}

/** Classify one solid (the Python main() body for one solid,
 * without the arg/config/material preamble and without the
 * toolplan block — V4.6). Returns the per-part manifest, the
 * DXF layer map (insertion order = first-add order), and the
 * report / manifest.txt texts. Throws CamwiseError
 * (step_unreadable / no_solids / fit_error) on the named
 * failures.
 *
 * The manifest's layers are in the no-plan order (dependency
 * order, profile last — the order a --no-toolplan child
 * writes, which the multi-part merge consumes). The returned
 * `emissionLayers` are the same layers in classifier-emission
 * order (addLayer order, before the no-plan ordering): the
 * single-part path plans on emission order — Python's
 * step_to_vcarve.py calls plan_tools on the layers as
 * classified, and the plan's cut-order tie-break is the input
 * index — so planning on the no-plan order would preserve the
 * wrong (alphabetical-by-name) order on ties (machined:
 * DRILL_D12.00_D3.00 before DRILL_D8.00_D5.00, PROFILE_THRU
 * before THROUGH_CUT). The multi path is unaffected: orient()
 * rebuilds the job layers from the per-part manifests. */
async function classifySolid(
  kernel: Kernel,
  solid: ShapeHandle,
  stepPath: string,
  opts: Required<ClassifyOptions>,
  material: MaterialSpec | null,
  autoOrientNote: string | null = null,
): Promise<{ manifest: PartManifest; dxfLayers: Map<string, ClassSeg[]>; dxfText: string | null; report: string; manifestTxt: string; emissionLayers: PartManifestLayer[] }> {
  const tol = opts.tol;
  const minTool = opts.minTool;
  const maxDrill = opts.maxDrill;
  // An AUTO-ORIENT AMBIGUOUS note seeds the flags first
  // (step_to_vcarve.py appends it before any other flag).
  const flags: string[] = autoOrientNote !== null ? [autoOrientNote] : [];
  const faces = await readFaces(kernel, solid, opts.signal);
  // The solid bbox is the UNION of the per-face bboxes, NOT
  // kernel.getBoundingBox(solid): the kernel's whole-shape box
  // adds a uniform +/-1e-7 tolerance gap (machined: spans
  // 120.0000002, tripping suggestMaterial to 130x90), while
  // Python's build123d bounding_box() uses BRepBndLib.AddOptimal
  // — per-face optimal boxes unioned, which the per-face
  // precise boxes reproduce bit-identically (machined BSpline
  // faces: -2.0000001/14.0000001 on both sides; the union is
  // (-60,-40,0)..(60,40,14.0000001), Python's solid bbox
  // exactly). The union also supplies the zmax the counterbore
  // fixup writes into a hole's z1 (14.0000001, not 14.0).
  const bb: BoundingBox = unionBoundingBoxes(faces.map((f) => f.bbox));
  const zmin = bb.zmin;
  const zmax = bb.zmax;
  const thickness = zmax - zmin;

  // ---- face walk: planar Z / Z-cylinders / measured non-prismatic
  const planarZ: { z: number; face: FaceRec }[] = [];
  const cylZ: { cx: number; cy: number; r: number; z0: number; z1: number; span: number; face: FaceRec }[] = [];
  const nonprismInfo: NonPrismInfo[] = [];
  const otherFaces: { face: FaceRec; why: string }[] = [];
  for (const f of faces) {
    if (f.kind === "plane") {
      const n = f.normal;
      if (Math.abs(Math.abs(n.z) - 1.0) < 1e-3) {
        planarZ.push({ z: f.z, face: f });
      } else if (Math.abs(Math.abs(n.x) - 1.0) < 1e-3 || Math.abs(Math.abs(n.y) - 1.0) < 1e-3) {
        // Vertical wall — expected in a prismatic part.
      } else {
        otherFaces.push({ face: f, why: `slanted planar face, normal ${formatVec(n)}` });
        nonprismInfo.push({
          kind: "chamfer",
          face: f,
          angleDeg: pyRound((Math.acos(Math.min(1.0, Math.abs(n.z))) * 180) / Math.PI, 1),
          zSpan: pyRound(f.bbox.zmax - f.bbox.zmin, 3),
          xySpan: pyRound(Math.max(f.bbox.xmax - f.bbox.xmin, f.bbox.ymax - f.bbox.ymin), 3),
        });
      }
    } else if (f.kind === "cylinder") {
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "cylinder") continue;
      const ax = data.axis;
      const loc = data.location;
      if (Math.abs(Math.abs(ax.z) - 1.0) < 1e-3) {
        const uv = kernel.uvBounds(f.handle);
        const span = Math.abs(uv.uMax - uv.uMin);
        cylZ.push({
          cx: loc.x,
          cy: loc.y,
          r: data.radius,
          z0: f.bbox.zmin,
          z1: f.bbox.zmax,
          span,
          face: f,
        });
      } else {
        otherFaces.push({
          face: f,
          why: `non-Z cylinder, axis ${fmt(ax.x)},${fmt(ax.y)},${fmt(ax.z)}`,
        });
        nonprismInfo.push({
          kind: "fillet",
          face: f,
          radius: pyRound(data.radius, 3),
          axis: [pyRound(ax.x, 2), pyRound(ax.y, 2), pyRound(ax.z, 2)],
        });
      }
    } else if (f.kind === "torus") {
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "torus") continue;
      otherFaces.push({ face: f, why: `torus face (fillet), minor radius ${fmt(data.minorRadius)}` });
      nonprismInfo.push({
        kind: "fillet",
        face: f,
        radius: pyRound(data.minorRadius, 3),
        majorRadius: pyRound(data.majorRadius, 3),
      });
    } else if (f.kind === "cone") {
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "cone") continue;
      const cax = data.axis;
      const cloc = data.location;
      const semiDeg = (data.semiAngle * 180) / Math.PI;
      otherFaces.push({
        face: f,
        why: `cone, semi-angle ${pyFormatFixed(semiDeg, 1)} deg, axis ${fmt(cax.x)},${fmt(cax.y)},${fmt(cax.z)}`,
      });
      nonprismInfo.push({
        kind: "taper",
        face: f,
        semiAngleDeg: pyRound(semiDeg, 1),
        axis: [pyRound(cax.x, 2), pyRound(cax.y, 2), pyRound(cax.z, 2)],
        cx: pyRound(cloc.x, 3),
        cy: pyRound(cloc.y, 3),
        z0: pyRound(f.bbox.zmin, 3),
        z1: pyRound(f.bbox.zmax, 3),
      });
    } else {
      otherFaces.push({
        face: f,
        why: `surface type ${geomAbsName(f.kind)}, centre Z ${fmt(f.center.z)}`,
      });
      nonprismInfo.push({ kind: "freeform", face: f, surfaceType: geomAbsName(f.kind) });
    }
  }
  for (const { face, why } of otherFaces) {
    // Faces measured into the post-processing plan get a
    // POST-PROCESS entry instead of this generic flag.
    if (nonprismInfo.some((info) => info.face === face)) continue;
    flags.push(`NON-PRISMATIC / REVIEW: ${why} (area ${pyFormatFixed(face.area, 1)} mm2, centre ${formatVec(face.center)})`);
  }

  // ---- holes: group cylinders by centre + radius, sum span
  const topOuterCircles = new Set<string>();
  for (const { z, face } of planarZ) {
    if (Math.abs(z - zmax) < 0.05 || Math.abs(z - zmin) < 0.05) {
      const circ = wireIsSingleCircle(kernel, face.outer);
      if (circ) {
        topOuterCircles.add(`${pyRound(circ.cx, 2)},${pyRound(circ.cy, 2)},${pyRound(circ.r, 3)}`);
      }
    }
  }
  // The group's centre/radius are the GROUP KEY values
  // (rounded to 2/2/3 dp) — Python iterates
  // sorted(groups.items()) and the hole's cx/cy/dia come from
  // the key, not from any one cylinder's raw location (the
  // raw occt-wasm cylinder location sits ~0.002 mm off the
  // key on the container holes; the key absorbs it).
  const groups = new Map<string, { cx: number; cy: number; r: number; cs: typeof cylZ }>();
  for (const c of cylZ) {
    const kx = pyRound(c.cx, 2);
    const ky = pyRound(c.cy, 2);
    const kr = pyRound(c.r, 3);
    const key = `${kx},${ky},${kr}`;
    const g = groups.get(key) ?? { cx: kx, cy: ky, r: kr, cs: [] };
    g.cs.push(c);
    groups.set(key, g);
  }
  const holes: HoleRec[] = [];
  const sortedGroups = [...groups.values()].sort((a, b) =>
    a.cx !== b.cx ? a.cx - b.cx : a.cy !== b.cy ? a.cy - b.cy : a.r - b.r,
  );
  for (const g of sortedGroups) {
    const { cx, cy, r } = g;
    if (topOuterCircles.has(`${pyRound(cx, 2)},${pyRound(cy, 2)},${pyRound(r, 3)}`)) continue;
    if (2 * r > maxDrill) continue;
    const totalSpan = g.cs.reduce((s, c) => s + c.span, 0);
    const z0 = Math.min(...g.cs.map((c) => c.z0));
    const z1 = Math.max(...g.cs.map((c) => c.z1));
    if (totalSpan >= 5.5) {
      let kind: HoleRec["kind"];
      if (Math.abs(z0 - zmin) < 0.05 && Math.abs(z1 - zmax) < 0.05) kind = "thru";
      else if (Math.abs(z1 - zmax) < 0.05) kind = "blind_top";
      else if (Math.abs(z0 - zmin) < 0.05) kind = "blind_bottom";
      else kind = "internal";
      holes.push({ cx, cy, dia: 2 * r, z0, z1, kind });
    } else {
      flags.push(
        `PARTIAL CYLINDER (fillet / rounded wall, not a hole): centre (${fmt(cx)},${fmt(cy)}) r=${fmt(r)} span=${pyFormatFixed((totalSpan * 180) / Math.PI, 0)}deg Z ${fmt(z0)}..${fmt(z1)}`,
      );
    }
  }
  // Counterbore / countersink fixups: a blind_bottom/internal
  // hole under a wider coaxial hole (or a Z cone) still goes
  // through the part.
  for (const h of holes) {
    if (h.kind === "blind_bottom" || h.kind === "internal") {
      if (Math.abs(h.z0 - zmin) >= 0.05) continue;
      let fixed = false;
      for (const w of holes) {
        if (w === h || w.dia <= h.dia) continue;
        if (
          Math.abs(w.cx - h.cx) < 0.05 &&
          Math.abs(w.cy - h.cy) < 0.05 &&
          Math.abs(w.z0 - h.z1) < 0.05 &&
          Math.abs(w.z1 - zmax) < 0.05
        ) {
          h.kind = "thru";
          h.z1 = zmax;
          flags.push(
            `COUNTERBORE THRU HOLE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) under D${fmt(w.dia)} counterbore — treated as thru`,
          );
          fixed = true;
          break;
        }
      }
      if (!fixed) {
        for (const info of nonprismInfo) {
          if (info.kind !== "taper") continue;
          const ax = info.axis;
          if (!ax || Math.abs(Math.abs(ax[2]!) - 1.0) > 1e-3) continue;
          if (
            Math.abs((info.cx ?? 1e9) - h.cx) < 0.05 &&
            Math.abs((info.cy ?? 1e9) - h.cy) < 0.05 &&
            Math.abs((info.z0 ?? 0) - h.z1) < 0.5 &&
            Math.abs((info.z1 ?? 0) - zmax) < 0.05
          ) {
            h.kind = "thru";
            h.z1 = zmax;
            flags.push(
              `COUNTERSUNK THRU HOLE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) under a ${pyFormatFixed(info.semiAngleDeg ?? 0, 0)} deg countersink — treated as thru`,
            );
            break;
          }
        }
      }
    }
  }

  // ---- planar Z faces: group by Z
  const byZ = new Map<number, { z: number; face: FaceRec }[]>();
  for (const { z, face } of planarZ) {
    const key = pyRound(z / Math.max(tol, 0.001), 0);
    const lst = byZ.get(key) ?? [];
    lst.push({ z, face });
    byZ.set(key, lst);
  }
  const zLevels: { z: number; faces: FaceRec[] }[] = [...byZ.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, lst]) => ({
      z: lst.reduce((s, e) => s + e.z, 0) / lst.length,
      faces: lst.map((e) => e.face),
    }));
  const topFaces = zLevels.filter((l) => Math.abs(l.z - zmax) < 0.05).flatMap((l) => l.faces);
  const bottomFaces = zLevels.filter((l) => Math.abs(l.z - zmin) < 0.05).flatMap((l) => l.faces);

  const isHoleBottom = (face: FaceRec): boolean => {
    const circ = wireIsSingleCircle(kernel, face.outer);
    if (!circ) return false;
    for (const h of holes) {
      if (
        Math.abs(h.cx - circ.cx) < 0.05 &&
        Math.abs(h.cy - circ.cy) < 0.05 &&
        Math.abs(h.dia / 2 - circ.r) < 0.05
      ) {
        return true;
      }
    }
    return false;
  };

  const pockets: PocketRec[] = [];
  // The second-side census (v428bottomcensus, F2a): every
  // bottom-side pocket/drill, named with type/footprint/depth
  // in the flags, the report, and the structured
  // bottom_features record — never a silent omission, and
  // never a duplicate flag two distinct features share (the
  // footprint distinguishes them). Census+report only: no
  // side-B toolpaths, no flip planning (F2b/F2c). The flag
  // prefixes stay POCKET/HOLE NOT FROM TOP — orient scoring
  // counts them (orient.ts).
  const bottomFeatures: BottomFeature[] = [];
  // Undercut ceiling vs bottom pocket (v428kookabus-
  // sidebgouge): a -Z face is a second-side pocket floor
  // only when its cavity opens to the bottom face — the
  // column below sampled points on the face is void to
  // zmin. A side-slot roof (kookabus P01 D15/D17.5/D21.2,
  // P02 D7.7) has solid below it; censusing it as a
  // bottom pocket flies side B through that solid. The
  // column stack is read off the planar-Z faces covering
  // each sample (-Z enters solid above it, +Z exits).
  const faceOutlineCache = new Map<FaceRec, BottomOutline>();
  const faceOutline = (face: FaceRec): BottomOutline => {
    let o = faceOutlineCache.get(face);
    if (!o) {
      o = bottomFloorOutline(kernel, face);
      faceOutlineCache.set(face, o);
    }
    return o;
  };
  const solidBelowCeiling = (face: FaceRec, z: number): boolean => {
    const outline = faceOutline(face);
    const fb = face.bbox;
    const w = fb.xmax - fb.xmin, h = fb.ymax - fb.ymin;
    const step = Math.min(2, Math.max(0.25, Math.sqrt((w * h) / 400)));
    const samples: [number, number][] = [];
    for (let x = fb.xmin + step / 2; x < fb.xmax; x += step) {
      for (let y = fb.ymin + step / 2; y < fb.ymax; y += step) {
        if (pointInBottomOutline(x, y, outline) &&
            distToBottomOutline(x, y, outline) >= 0.2) {
          samples.push([x, y]);
        }
      }
    }
    if (!samples.length) samples.push([face.center.x, face.center.y]);
    // Mixed face (kookabus cavity ceiling spans a wall
    // strip with solid below plus the cavity void, ~1%
    // of samples; side-slot roof D17.5 reads 25%): a
    // bottom pocket when nearly all sampled columns
    // open to the bottom; an undercut ceiling when a
    // material fraction stands over solid.
    let solidSamples = 0;
    for (const [x, y] of samples) {
      const stack = planarZ
        .filter(({ z: fz, face: g }) =>
          fz < z - 0.05 &&
          x >= g.bbox.xmin - 0.01 && x <= g.bbox.xmax + 0.01 &&
          y >= g.bbox.ymin - 0.01 && y <= g.bbox.ymax + 0.01 &&
          pointInBottomOutline(x, y, faceOutline(g)))
        .sort((a, b) => a.z - b.z);
      let solid = false;
      let start = 0;
      for (const { z: fz, face: g } of stack) {
        if (g.normal.z < -0.5) {
          if (!solid) { solid = true; start = fz; }
        } else if (g.normal.z > 0.5 && solid) {
          if (fz - start > 0.05) {
            if (process.env.CLASSIFY_UNDERCUT_DEBUG) {
              console.error(`[undercut] ceiling ${z} sample (${x.toFixed(2)},${y.toFixed(2)}) interval ${start}..${fz} stack ${stack.map((s) => `${s.z}:${s.face.normal.z}`).join(" ")}`);
            }
            solidSamples++;
            solid = false;
            break;
          }
          solid = false;
        }
      }
      if (solid && z - start > 0.05) {
        if (process.env.CLASSIFY_UNDERCUT_DEBUG) {
          console.error(`[undercut] ceiling ${z} sample (${x.toFixed(2)},${y.toFixed(2)}) solid-to-ceiling from ${start} stack ${stack.map((s) => `${s.z}:${s.face.normal.z}`).join(" ")}`);
        }
        solidSamples++;
      }
    }
    if (process.env.CLASSIFY_UNDERCUT_DEBUG) {
      console.error(`[undercut] ceiling ${z} bbox ${fb.xmin.toFixed(1)},${fb.ymin.toFixed(1)}..${fb.xmax.toFixed(1)},${fb.ymax.toFixed(1)} solid ${solidSamples}/${samples.length}`);
    }
    return solidSamples * 20 > samples.length;
  };
  for (const { z, faces: fs } of zLevels) {
    if (Math.abs(z - zmax) < 0.05 || Math.abs(z - zmin) < 0.05) continue;
    for (const f of fs) {
      if (isHoleBottom(f)) continue;
      // Opening side (BRA-21): a pocket floor's outward normal
      // points INTO the cavity. +Z = the cavity opens upward
      // and the pocket is cuttable from the top. -Z = the
      // cavity opens on the bottom face (or the face is an
      // undercut ceiling) — second-side work: censused with
      // its footprint (the floor face's bbox; the area is the
      // floor face's own, annular around a boss island),
      // nothing emitted in this setup.
      const nz = f.normal.z;
      if (nz < -0.5) {
        const fb = f.bbox;
        if (solidBelowCeiling(f, z)) {
          flags.push(
            `POCKET NOT FROM TOP (UNDERCUT CEILING, solid below the face): footprint (${fmt(fb.xmin)},${fmt(fb.ymin)})..(${fmt(fb.xmax)},${fmt(fb.ymax)}) ${fmt(fb.xmax - fb.xmin)}x${fmt(fb.ymax - fb.ymin)} mm, ceiling Z ${fmt(z)} — the cavity does not open to the bottom face, so it is not second-side work and no toolpath is emitted for it in either setup; post-process / manual`,
          );
          continue;
        }
        // Non-rectangular floor (area != bbox area, the
        // isRectangularBottomPocket proof): record the
        // outline so side B can clear the true shape
        // (F2e). Rectangular floors carry no outline —
        // byte-identical census to F2c.
        const bboxArea = Math.abs((fb.xmax - fb.xmin) * (fb.ymax - fb.ymin));
        const rectangular =
          bboxArea > 0 &&
          Math.abs(f.area - bboxArea) <= Math.max(0.01, bboxArea * 0.001);
        bottomFeatures.push({
          type: "pocket",
          side: "bottom",
          footprint_mm: [
            pyRound(fb.xmin, 3),
            pyRound(fb.ymin, 3),
            pyRound(fb.xmax, 3),
            pyRound(fb.ymax, 3),
          ],
          depth_mm: pyRound(z - zmin, 3),
          floor_z_mm: pyRound(z, 3),
          area_mm2: pyRound(f.area, 3),
          ...(rectangular ? {} : { outline_mm: bottomFloorOutline(kernel, f) }),
        });
        flags.push(
          `POCKET NOT FROM TOP (second-side pocket, cavity opens downward): footprint (${fmt(fb.xmin)},${fmt(fb.ymin)})..(${fmt(fb.xmax)},${fmt(fb.ymax)}) ${fmt(fb.xmax - fb.xmin)}x${fmt(fb.ymax - fb.ymin)} mm, floor Z ${fmt(z)}, depth ${fmt(z - zmin)} from the bottom face — no toolpath emitted in this setup; cut as second-side work after a flip`,
        );
        continue;
      }
      const poly = wireSamplePoints(kernel, f.outer);
      pockets.push({
        z,
        depth: zmax - z,
        face: f,
        segs: wireSegments(kernel, f.outer),
        poly,
        inner: f.inners.map((w) => wireSegments(kernel, w)),
        innerPolys: f.inners.map((w) => wireSamplePoints(kernel, w)),
        start: 0,
        parent: null,
        cut: 0,
        suppressed: false,
      });
    }
  }
  // Pocket-in-pocket start depths via containment (shallow first;
  // the parent is recorded: a child DEPENDS on its parent, BRA-14).
  pockets.sort((a, b) => a.depth - b.depth);
  for (const p of pockets) {
    p.start = 0.0;
    p.parent = null;
    // F13 circles: test a point ON the pocket face, not the face
    // centre. An annular pocket's centre lies in its hole — for
    // Brandon's concentric-circles part it lies inside the shallow
    // blue disc, so the deeper annulus was parented to that disc
    // and started at its floor instead of clearing from the top.
    // Nudge the first outer-wire sample a hair toward the centre;
    // if that leaves the outer wire (a very thin annulus), fall
    // back to the centre, preserving the old behaviour there.
    const c = (() => {
      const first = p.poly[0];
      if (!first) return p.face.center;
      const dx = p.face.center.x - first.x;
      const dy = p.face.center.y - first.y;
      const len = Math.hypot(dx, dy);
      if (len <= 1e-9) return p.face.center;
      const probe = { x: first.x + (dx / len) * 0.1, y: first.y + (dy / len) * 0.1 };
      return pointInPolygon(probe.x, probe.y, p.poly) ? probe : p.face.center;
    })();
    for (const q of pockets) {
      if (q === p || q.depth >= p.depth) continue;
      if (pointInPolygon(c.x, c.y, q.poly)) {
        if (q.depth > p.start) {
          p.start = q.depth;
          p.parent = q;
        }
      }
    }
    p.cut = p.depth - p.start;
  }
  const pocketLayerName = (p: PocketRec): string =>
    Math.abs(p.start) < 0.005 ? `POCKET_D${fmt(p.depth)}` : `POCKET_D${fmt(p.depth)}_START${fmt(p.start)}`;

  // ---- pocket suppression, decided BEFORE layer building
  for (const p of pockets) {
    p.suppressed = false;
    if (!p.poly.length) continue;
    for (const info of nonprismInfo) {
      const f = info.face;
      const fb = f.bbox;
      const zspan = fb.zmax - fb.zmin;
      let substantial: boolean;
      if (info.kind === "taper" || info.kind === "freeform") {
        substantial = true;
      } else {
        // 0.6, not 0.5: a floor fillet's Z span is exactly its
        // radius, and R2 on a 4 mm pocket is 0.5 — that must NOT
        // suppress the pocket (floating point would flip it).
        substantial = zspan > 0.6 * p.depth;
      }
      if (!substantial) continue;
      const edges = kernel.getSubShapes(f.handle, "edge");
      if (!edges.length) continue;
      let lowEdge: ShapeHandle | null = null;
      let lowZ = Infinity;
      for (const e of edges) {
        const c = edgeCenterOfMass(kernel, e);
        if (c.z < lowZ) {
          lowZ = c.z;
          lowEdge = e;
        }
      }
      if (lowEdge === null) continue;
      const c = edgeCenterOfMass(kernel, lowEdge);
      if (Math.abs(c.z - p.z) > 0.05) continue;
      if (distToPolyBoundary(c.x, c.y, p.poly) < 0.1) {
        p.suppressed = true;
        flags.push(
          `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)} — ${info.kind} wall, Z span ${fmt(zspan)} mm`,
        );
        break;
      }
    }
  }
  // A child pocket whose parent is suppressed has no surface to
  // start from either.
  for (const p of pockets) {
    if (p.parent !== null && p.parent.suppressed && !p.suppressed) {
      p.suppressed = true;
      flags.push(
        `POCKET SUPPRESSED (parent pocket suppressed): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)} — its parent has non-vertical walls`,
      );
    }
  }
  // ---- v-carve detection (v428vcarvedetect, VCa): a
  // flat-floor tapered-wall pocket opening on the top face
  // whose walls all measure one wall angle from vertical,
  // whose included angle matches a sane V-bit, and whose top
  // opening is the floor outline expanded by
  // depth*tan(wall angle) is a v-carve candidate: the
  // VCARVE layer is proposed on the OPENING outline (emitted
  // in the layer-building section) with a named
  // vcarve_detected flag carrying the measured evidence, and
  // the pocket suppression + wall post-process entries are
  // consumed. Mixed walls / an included angle matching no
  // sane bit / an opening that is not the floor expanded by
  // the wall inset are named vcarve_ambiguous, never guessed.
  // Opt-out (config vcarve.detect=false) skips this whole
  // block: the prior classification stands byte-identical.
  interface VCarveDetection {
    pocket: PocketRec;
    openingSegs: ClassSeg[];
    openingPoly: Pt[];
    wallAngleDeg: number;
    bitAngleDeg: number;
    bitDiaMm: number;
    layerName: string;
  }
  const vcarveDetections: VCarveDetection[] = [];
  const vcarveDetectedPockets = new Set<PocketRec>();
  const vcarveWallFaces = new Set<FaceRec>();
  // V-carve inlay pair (v428inlaypair): hostile parameters
  // refuse by name even when config validation was bypassed
  // (direct classifyStep callers) — never a guessed plug.
  const inlay = opts.vcarveInlay;
  if (inlay) {
    if (!Number.isFinite(inlay.glue_gap_mm) || inlay.glue_gap_mm < 0) {
      throw new CamwiseError(
        "inlay_pair_glue_gap_negative",
        `inlay_pair_glue_gap_negative: vcarve.inlay.glue_gap_mm must be a number >= 0, got ${inlay.glue_gap_mm}`,
        1,
      );
    }
    if (!Number.isFinite(inlay.start_depth_mm) || inlay.start_depth_mm < 0) {
      throw new CamwiseError(
        "inlay_pair_start_depth_negative",
        `inlay_pair_start_depth_negative: vcarve.inlay.start_depth_mm must be a number >= 0, got ${inlay.start_depth_mm}`,
        1,
      );
    }
    if (!Number.isFinite(inlay.plug_stock_mm) || inlay.plug_stock_mm <= 0) {
      throw new CamwiseError(
        "inlay_pair_plug_stock_invalid",
        `inlay_pair_plug_stock_invalid: vcarve.inlay.plug_stock_mm must be a number > 0, got ${inlay.plug_stock_mm}`,
        1,
      );
    }
  }
  if (opts.vcarveDetect) {
    const SANE_BIT_ANGLES = [30, 45, 60, 90, 120];
    // Caches (kookabus-scale parts: pockets x top inners x
    // nonprism faces must not re-sample wires or re-measure
    // wall normals per pocket).
    let topInners: { wire: ShapeHandle; poly: Pt[]; area: number; bbox: [number, number, number, number] }[] | null = null;
    const wallMeasure = new Map<FaceRec, { angleDeg: number; sculpted: boolean } | null>();
    for (const p of pockets) {
      if (p.parent !== null || Math.abs(p.start) >= 0.005) continue;
      if (!(p.depth > 0.1) || !p.poly.length || p.inner.length) continue;
      // Cheap prefilter: a candidate needs a non-prismatic
      // wall spanning floor -> top; vertical pockets (the
      // common case) never pay the opening search.
      const zWalls = nonprismInfo.filter(
        (info) =>
          info.kind !== "fillet" &&
          Math.abs(info.face.bbox.zmin - p.z) <= 0.06 &&
          Math.abs(info.face.bbox.zmax - zmax) <= 0.06,
      );
      if (!zWalls.length) continue;
      if (topInners === null) {
        topInners = [];
        for (const f of topFaces) {
          for (const w of f.inners) {
            const poly = wireSamplePoints(kernel, w);
            if (poly.length < 3) continue;
            let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
            for (const q of poly) {
              if (q.x < x0) x0 = q.x;
              if (q.y < y0) y0 = q.y;
              if (q.x > x1) x1 = q.x;
              if (q.y > y1) y1 = q.y;
            }
            topInners.push({ wire: w, poly, area: Math.abs(polyArea(poly)), bbox: [x0, y0, x1, y1] });
          }
        }
      }
      // The top opening: the smallest top-face inner wire
      // containing the floor centre, larger than the floor.
      const floorArea = Math.abs(polyArea(p.poly));
      let opening: { segs: ClassSeg[]; poly: Pt[]; area: number; bbox: [number, number, number, number] } | null = null;
      for (const inn of topInners) {
        if (!(inn.area > floorArea * 1.01)) continue;
        if (opening !== null && inn.area >= opening.area) continue;
        const cx = p.face.center.x, cy = p.face.center.y;
        if (cx < inn.bbox[0] || cx > inn.bbox[2] || cy < inn.bbox[1] || cy > inn.bbox[3]) continue;
        if (!pointInPolygon(cx, cy, inn.poly)) continue;
        opening = { segs: wireSegments(kernel, inn.wire), poly: inn.poly, area: inn.area, bbox: inn.bbox };
      }
      if (opening === null || !opening.segs.length) continue;
      // Wall faces: non-prismatic faces spanning floor -> top
      // with their centre inside the opening. A vertical-wall
      // pocket has none (its walls are planar vertical, never
      // in nonprismInfo) and stays a pocket, unflagged.
      const walls: { info: NonPrismInfo; angleDeg: number; sculpted: boolean }[] = [];
      for (const info of zWalls) {
        const f = info.face;
        if (
          f.center.x < opening.bbox[0] - 0.1 || f.center.x > opening.bbox[2] + 0.1 ||
          f.center.y < opening.bbox[1] - 0.1 || f.center.y > opening.bbox[3] + 0.1
        ) {
          continue;
        }
        if (
          !pointInPolygon(f.center.x, f.center.y, opening.poly) &&
          distToPolyBoundary(f.center.x, f.center.y, opening.poly) >= 0.1
        ) {
          continue;
        }
        const cached = wallMeasure.get(f);
        if (cached !== undefined) {
          if (cached !== null) walls.push({ info, angleDeg: cached.angleDeg, sculpted: cached.sculpted });
          continue;
        }
        let angleDeg: number;
        let sculpted = false;
        if (info.kind === "taper") {
          const ax = info.axis;
          if (!ax || Math.abs(Math.abs(ax[2]!) - 1.0) > 1e-3) {
            wallMeasure.set(f, null);
            continue;
          }
          angleDeg = Math.abs(info.semiAngleDeg ?? NaN);
        } else {
          // Slanted plane / ruled freeform wall: the wall
          // angle from vertical is asin(|nz|) of the oriented
          // normal (vertical wall nz=0, flat face nz=1).
          angleDeg =
            (Math.asin(Math.min(1, Math.abs(f.normal.z))) * 180) / Math.PI;
          if (info.kind === "freeform") {
            // A ruled wall's normal is constant; a sculpted
            // wall's nz varies across the face — named
            // ambiguous below, never read as one angle.
            try {
              const uv = kernel.uvBounds(f.handle);
              for (const fu of [0.25, 0.75]) {
                for (const fv of [0.25, 0.75]) {
                  const n = kernel.surfaceNormal(
                    f.handle,
                    uv.uMin + (uv.uMax - uv.uMin) * fu,
                    uv.vMin + (uv.vMax - uv.vMin) * fv,
                  );
                  if (Math.abs(Math.abs(n.z) - Math.abs(f.normal.z)) > 0.05) {
                    sculpted = true;
                  }
                }
              }
            } catch {
              sculpted = true;
            }
          }
        }
        if (!Number.isFinite(angleDeg)) {
          wallMeasure.set(f, null);
          continue;
        }
        wallMeasure.set(f, { angleDeg, sculpted });
        walls.push({ info, angleDeg, sculpted });
      }
      if (!walls.length) continue;
      const ambiguous = (why: string): void => {
        flags.push(
          `vcarve_ambiguous: tapered-wall pocket floor Z ${fmt(p.z)}, depth ${fmt(p.depth)} mm — ${why}; no v-carve layer proposed (named, not guessed; opt out of detection with config vcarve.detect=false)`,
        );
      };
      if (walls.some((w) => w.sculpted)) {
        ambiguous("wall surface is sculpted (normal varies across the face), not a ruled V-bit wall");
        continue;
      }
      const angles = walls.map((w) => w.angleDeg);
      const wallAngle = angles.reduce((a, b) => a + b, 0) / angles.length;
      if (Math.max(...angles) - Math.min(...angles) > 1.5) {
        const named = [...new Set(angles.map((a) => pyFormatFixed(a, 1)))].join("/");
        ambiguous(`mixed wall angles ${named} deg from vertical`);
        continue;
      }
      const included = 2 * wallAngle;
      const bitAngle = SANE_BIT_ANGLES.reduce((best, a) =>
        Math.abs(a - included) < Math.abs(best - included) ? a : best,
      );
      if (Math.abs(bitAngle - included) > 2.0) {
        ambiguous(
          `wall angle ${pyFormatFixed(wallAngle, 1)} deg from vertical, included angle ${pyFormatFixed(included, 1)} deg matches no sane V-bit (30/45/60/90/120)`,
        );
        continue;
      }
      // The opening must be the floor expanded by the wall
      // inset on every side — a vertical wall segment or a
      // merged opening breaks a side and is named, not cut.
      const inset = p.depth * Math.tan((wallAngle * Math.PI) / 180);
      const fb = segsBbox(p.segs);
      const ob = segsBbox(opening.segs);
      const sides = [fb[0] - ob[0], ob[2] - fb[2], fb[1] - ob[1], ob[3] - fb[3]];
      if (sides.some((sd) => Math.abs(sd - inset) > Math.max(0.15, 0.05 * inset))) {
        ambiguous(
          `top opening is not the floor outline expanded by the wall inset ${fmt(inset)} mm (side expansions ${sides.map((sd) => fmt(sd)).join("/")} mm)`,
        );
        continue;
      }
      const bitDia = 2 * p.depth * Math.tan(((bitAngle / 2) * Math.PI) / 180);
      if (!(bitDia >= 1 && bitDia <= 32)) {
        ambiguous(
          `suggested ${bitAngle} deg V-bit diameter ${fmt(bitDia)} mm is outside the sane 1-32 mm range for depth ${fmt(p.depth)} mm`,
        );
        continue;
      }
      const layerName = inlay
        ? `VCARVE_D${fmt(p.depth)}_FEMALE`
        : `VCARVE_D${fmt(p.depth)}`;
      vcarveDetections.push({
        pocket: p,
        openingSegs: opening.segs,
        openingPoly: opening.poly,
        wallAngleDeg: wallAngle,
        bitAngleDeg: bitAngle,
        bitDiaMm: bitDia,
        layerName,
      });
      vcarveDetectedPockets.add(p);
      for (const w of walls) vcarveWallFaces.add(w.info.face);
      // Consume the suppression: the pocket layer stays
      // unemitted (suppressed), but the flag is replaced by
      // the detection evidence below.
      p.suppressed = true;
      const supPrefix =
        `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)}`;
      for (let i = flags.length - 1; i >= 0; i--) {
        if (flags[i]!.startsWith(supPrefix)) flags.splice(i, 1);
      }
      flags.push(
        `vcarve_detected: tapered-wall pocket floor Z ${fmt(p.z)}, depth ${fmt(p.depth)} mm, wall angle ${pyFormatFixed(wallAngle, 1)} deg from vertical — ${layerName} layer proposed with ${bitAngle} deg V-bit dia ${fmt(bitDia)} mm (opt out with config vcarve.detect=false)`,
      );
    }
  }
  if (inlay && !vcarveDetections.length) {
    // Pair requested but nothing to pair: named, not guessed
    // (the plain classification stands).
    const why = !opts.vcarveDetect
      ? "v-carve detection is opted out (config vcarve.detect=false)"
      : flags.some((f) => f.includes("vcarve_ambiguous"))
        ? "the tapered-wall feature is vcarve_ambiguous (see flag above)"
        : "no detected v-carve feature on this part";
    flags.push(
      `inlay_pair_unavailable: config vcarve.inlay requested a male/female pair (glue gap ${fmt(inlay.glue_gap_mm)} mm, start depth ${fmt(inlay.start_depth_mm)} mm, plug stock ${fmt(inlay.plug_stock_mm)} mm) but ${why} — no male plug layer proposed`,
    );
  }
  const pocketFloorLayer = new Map<number, string>();
  const pocketByLayer = new Map<string, PocketRec>();
  const pocketsByFloorZ = new Map<number, PocketRec[]>();
  for (const p of pockets) {
    if (p.suppressed) continue;
    pocketFloorLayer.set(pyRound(p.z, 3), pocketLayerName(p));
    pocketByLayer.set(pocketLayerName(p), p);
    const lst = pocketsByFloorZ.get(pyRound(p.z, 3)) ?? [];
    lst.push(p);
    pocketsByFloorZ.set(pyRound(p.z, 3), lst);
  }

  // ---- profile: the silhouette — the union of the outer
  // wires of ALL planar Z faces, fused at Z=0 (V3 corpus-b2).
  // The old largest-single-face pick missed regions that exist
  // only at other Z levels (ColletWrench's head lives on the
  // Z 18 top halves + the Z -12 bottom face, not on the Z 6.00
  // handle face — the profile came out 21.29 mm short). The
  // fuse replaces the pick entirely, so the 1-ULP tie-break
  // discussion below the old pick is moot for the profile: the
  // fused wire is one wire, and the moved solid is still
  // classified in memory (classifySolidPart) so no
  // export/import round-trip adds its own noise on top. The
  // largest-face pick survives ONLY as the fallback when the
  // fuse fails — and there it keeps the plain first-max
  // (matching Python's max() on the same input), because the
  // top/bottom areas of a straight extrusion differ by ~1 ULP
  // in the sampled-polygon area and which is larger flips
  // between STEP exporters and between the local and moved
  // solids, and no tie-break rule reproduces Python's pick
  // (see the old comment, kept with the fallback below).
  const outerWireArea = (f: FaceRec): number => {
    try {
      return Math.abs(polyArea(wireSamplePoints(kernel, f.outer)));
    } catch {
      return 0;
    }
  };
  // ---- end outline: the convex hull of an end's faces' outer-wire
  // points (B10). The flag below used to compare the largest single
  // face's outer-wire area at each end — but that number is an OUTLINE
  // area only when the outer wire is a simple loop. When the top face
  // is a wall-top ring or strip, its outer wire traces the ring/strip
  // itself, so the shoelace returns the FACE area (kookabus P01's top
  // ring: 1365 mm2; the 18650 case's top strips: 179 mm2), while the
  // bottom number is the part outline (14172 / 6537 mm2) — an
  // unlike-quantity comparison, presented as "top vs bottom outline".
  // The hull is the outer boundary at that end, the same measure on
  // both ends: for a ring face it is the ring's outer perimeter (P01
  // top hull 14651 mm2 = the silhouette extent), for strips it spans
  // them (case top hull 4919 mm2). It is a convex approximation — a
  // concave end outline reads larger than its true outline — but the
  // flag asks whether the part's EXTENT changes end to end, which is
  // exactly what the hull measures; when both ends share the extent
  // the flag stays silent even if one end is concave.
  const hullAreaOfPoints = (pts: Pt[]): number => {
    if (pts.length < 3) return 0;
    const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
    const uniq: Pt[] = [];
    for (const p of sorted) {
      const last = uniq[uniq.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 1e-9) uniq.push(p);
    }
    if (uniq.length < 3) return 0;
    const cross = (o: Pt, a: Pt, b: Pt): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower: Pt[] = [];
    for (const p of uniq) {
      while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
      lower.push(p);
    }
    const upper: Pt[] = [];
    for (let i = uniq.length - 1; i >= 0; i--) {
      const p = uniq[i]!;
      while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
      upper.push(p);
    }
    return polyArea([...lower.slice(0, -1), ...upper.slice(0, -1)]);
  };
  const endOutlineArea = (faces: FaceRec[]): number => {
    const pts: Pt[] = [];
    for (const f of faces) {
      try {
        pts.push(...wireSamplePoints(kernel, f.outer));
      } catch {
        continue;
      }
    }
    return hullAreaOfPoints(pts);
  };
  let profileSegs: ClassSeg[] = [];
  let profilePoly: Pt[] = [];
  let profileSource = "";
  let topInner: ShapeHandle[] = [];
  if (planarZ.length) {
    const sil = silhouetteOuterWire(kernel, planarZ);
    if (sil !== null) {
      profileSegs = wireSegments(kernel, sil.wire);
      profilePoly = wireSamplePoints(kernel, sil.wire);
      profileSource = "silhouette (union of all planar Z faces)";
      // v428vcarvedetect: a rest region whose area is exactly
      // a detected v-carve floor's area is that floor's
      // projection inside the profile, not a disjoint part
      // region — it does not raise the disjoint flag.
      const restAreas = sil.restAreas.filter(
        (a) =>
          !vcarveDetections.some(
            (d) => Math.abs(a - d.pocket.face.area) < 0.01,
          ),
      );
      if (restAreas.length) {
        // The leftover areas are the known residual's exact
        // value (B2 residual: ColletWrench's 1.344 mm2 slab) —
        // print them exactly (3 decimals, trailing zeros
        // trimmed), not rounded to the integer, so the flag
        // pins the residual instead of hiding whether it is
        // 1.344 or 1.499 mm2.
        const exactArea = (a: number): string =>
          pyFormatFixed(a, 3).replace(/0+$/, "").replace(/\.$/, "");
        flags.push(
          `SILHOUETTE UNION HAS ${restAreas.length + 1} DISJOINT REGIONS (other areas ${restAreas.map(exactArea).join(", ")} mm2) — profile takes the largest; check the rest before cutting`,
        );
      }
    } else {
      // Fuse failed — fall back to the largest single face
      // (Python: max(..., key=_outer_wire_area) — first
      // maximal in face order). The top/bottom areas of a
      // straight extrusion differ by ~1 ULP in the
      // sampled-polygon area, and which is larger flips
      // between STEP exporters (build123d vs occt-wasm
      // exportStep) and between the local and moved solids
      // (the location transform rounds the sample points) —
      // Python itself picks the bottom face for eight_parts
      // P03 on its own moved STEP and the top face on the
      // TS-exported one. A tie-break does NOT fix this:
      // "prefer the lower face" matches eight_parts P03 and
      // kookabus P03 but breaks machined (Python picks its
      // top face on the same kind of near-tie), and "prefer
      // the first in face order" matches machined and
      // container P01 but breaks eight_parts P03 — the picks
      // are decided by 1-ULP sampled-area noise that no rule
      // reproduces. So the fallback pick stays a plain
      // first-max (matching Python's max() on the same
      // input). This branch is the fuse-failure fallback
      // only — the normal path is the fused CCW wire above
      // (measured 2026-12-08: fuse ok on 64/64 solids with
      // planar Z faces, fallback on no measurable input). A
      // wild fuse failure could still flip the profile
      // direction on 1-ULP noise (e.g. kookabus P03's
      // Z 6.00 vs Z 9.00 faces, same outline) — geometry
      // identical, decisions identical, pin-documented in
      // lib/pipeline/profile_tiebreak.test.ts; decision
      // record docs-v4/cli-port.md + orient-port.md
      // Follow-ups.
      let profFace = planarZ[0]!.face;
      let bestArea = -1;
      for (const { face } of planarZ) {
        const a = outerWireArea(face);
        if (a > bestArea) {
          bestArea = a;
          profFace = face;
        }
      }
      profileSegs = wireSegments(kernel, profFace.outer);
      profilePoly = wireSamplePoints(kernel, profFace.outer);
      profileSource = `Z ${fmt(profFace.center.z)} face`;
    }
    // The taken outline's own area + the end outlines, all as outline
    // areas (B10): the taken profile is the silhouette union (or the
    // fallback Z face) — its area is polyArea(profilePoly) — and each
    // end's outline is the hull of that end's faces (endOutlineArea),
    // so the comparison is outline vs outline, never a wall-top face
    // area against an outline. The flag names the taken outline's area
    // and the face/region it was taken from (profileSource).
    const takenArea = polyArea(profilePoly);
    const topOutline = endOutlineArea(topFaces);
    const botOutline = endOutlineArea(bottomFaces);
    if (topOutline > 0 && botOutline > 0) {
      const diff = Math.abs(topOutline - botOutline) / Math.max(topOutline, botOutline);
      if (diff > 0.01) {
        flags.push(
          `PROFILE OUTLINE DIFFERS top vs bottom by ${fmtPct(diff)} (top outline ${pyFormatFixed(topOutline, 0)} mm2, bottom outline ${pyFormatFixed(botOutline, 0)} mm2) — profile taken from ${profileSource}, area ${pyFormatFixed(takenArea, 0)} mm2; an edge fillet/chamfer is in the post-processing plan, not in the DXF`,
        );
      }
    }
    // Vertical-wall check: if any vertical face sticks out
    // beyond the profile, the profile is undersized.
    if (profilePoly.length) {
      const px = profilePoly.map((p) => p.x);
      const py = profilePoly.map((p) => p.y);
      const wall: [number, number, number, number] = [1e18, 1e18, -1e18, -1e18];
      for (const f of faces) {
        let isVert = false;
        if (f.kind === "plane") {
          const n2 = f.normal;
          isVert = Math.abs(Math.abs(n2.x) - 1.0) < 1e-3 || Math.abs(Math.abs(n2.y) - 1.0) < 1e-3;
        } else if (f.kind === "cylinder") {
          const data = kernel.surfaceData(f.handle);
          if (data.kind === "cylinder") {
            const ax2 = data.axis;
            isVert = Math.abs(Math.abs(ax2.z) - 1.0) < 1e-3;
          }
        }
        if (isVert) {
          const fb = f.bbox;
          wall[0] = Math.min(wall[0], fb.xmin);
          wall[1] = Math.min(wall[1], fb.ymin);
          wall[2] = Math.max(wall[2], fb.xmax);
          wall[3] = Math.max(wall[3], fb.ymax);
        }
      }
      if (wall[2] > -1e17) {
        const over = Math.max(
          Math.min(...px) - wall[0],
          Math.min(...py) - wall[1],
          wall[2] - Math.max(...px),
          wall[3] - Math.max(...py),
        );
        if (over > 0.05) {
          flags.push(
            `VERTICAL WALLS EXTEND ${fmt(over)} mm BEYOND PROFILE — edge fillet/chamfer on both top and bottom, profile may be undersized; check the wall footprint before cutting`,
          );
        }
      }
    }
    topInner = topFaces.flatMap((f) => f.inners);
  } else {
    flags.push("NO PLANAR Z FACE FOUND — check Z-up / orientation");
    topInner = [];
  }


  // Shared V-bit selection (v428chamferdetect, reused by
  // v428countersinkfly — one tool-selection rule, never
  // forked): config-named bit first, else the tool crib;
  // included angle within tolerance and bit radius
  // reaching needRadius(angle). Tool data is never invented:
  // no match returns the named not-flown remedy.
  const selectVBit = (args: {
    cfg: ChamferFlyConfig;
    included: number;
    needRadius: (angle: number) => number;
    feature: string;
    configKey: string;
    reachPhrase: (angle: number) => string;
  }): {
    tool: { angle: number; dia: number; source: string } | null;
    notFlown: string | null;
  } => {
    const angleTol = args.cfg.angle_tolerance_deg ?? 2;
    const reach = (angle: number, dia: number): boolean =>
      args.needRadius(angle) <= dia / 2 + 1e-9;
    if (
      typeof args.cfg.vbit_angle_deg === "number" &&
      typeof args.cfg.vbit_dia_mm === "number"
    ) {
      const a = args.cfg.vbit_angle_deg;
      const d = args.cfg.vbit_dia_mm;
      if (Math.abs(a - args.included) > angleTol) {
        return {
          tool: null,
          notFlown:
            `config V-bit included angle ${pyFormatFixed(a, 1)} deg does not match the ` +
            `measured ${pyFormatFixed(args.included, 1)} deg within ${pyFormatFixed(angleTol, 1)} deg — ` +
            `name a ${pyFormatFixed(args.included, 0)} deg V-bit in config ${args.configKey}.vbit_angle_deg/vbit_dia_mm or the tool crib`,
        };
      }
      if (!reach(a, d)) {
        return {
          tool: null,
          notFlown:
            `${args.feature} is wider than the config V-bit reach: ${args.reachPhrase(a)}, ` +
            `bit dia ${fmt(d)} mm gives ${fmt(d / 2)} mm — name a larger-diameter V-bit`,
        };
      }
      return { tool: { angle: a, dia: d, source: "config" }, notFlown: null };
    }
    const cribBits = (opts.toolCrib?.tools ?? []).filter(
      (t) => t.kind === "v-bit" && typeof t.angle_deg === "number",
    );
    const matching = cribBits
      .filter((t) => Math.abs(t.angle_deg! - args.included) <= angleTol)
      .sort((x, y) => x.dia_mm - y.dia_mm);
    const reaching = matching.find((t) => reach(t.angle_deg!, t.dia_mm));
    if (reaching) {
      return {
        tool: {
          angle: reaching.angle_deg!,
          dia: reaching.dia_mm,
          source: `tool crib ${reaching.id}`,
        },
        notFlown: null,
      };
    }
    if (matching.length) {
      const t = matching[matching.length - 1]!;
      return {
        tool: null,
        notFlown:
          `${args.feature} is wider than the crib V-bit reach: ${args.reachPhrase(t.angle_deg!)}, ` +
          `largest matching crib bit ${t.id} dia ${fmt(t.dia_mm)} mm gives ${fmt(t.dia_mm / 2)} mm — ` +
          `record a larger-diameter V-bit in the crib or name one in config`,
      };
    }
    if (cribBits.length) {
      return {
        tool: null,
        notFlown:
          `no V-bit in the tool crib matches the measured included angle ` +
          `${pyFormatFixed(args.included, 1)} deg within ${pyFormatFixed(angleTol, 1)} deg ` +
          `(crib angles ${cribBits.map((t) => pyFormatFixed(t.angle_deg!, 0)).join("/")}) — ` +
          `record a matching V-bit in the crib or name one in config ${args.configKey}.vbit_angle_deg/vbit_dia_mm`,
      };
    }
    return {
      tool: null,
      notFlown:
        `no V-bit named in config and none in the tool crib — name a ` +
        `${pyFormatFixed(args.included, 0)} deg V-bit in config ${args.configKey}.vbit_angle_deg/vbit_dia_mm ` +
        `or record one in the tool crib (tool data is never invented)`,
    };
  };

  // ---- modeled engraving groove (v428engraving,
  // v428arcengraving arc strokes, v428bottomengraving
  // bottom face): opt-in only (config engraving.fly=
  // true; default off leaves every flag/layer byte-
  // identical). A shallow narrow groove stroke on a
  // face — V (paired slanted planes/cones meeting at
  // an apex line), U-round (horizontal-axis cylinder /
  // torus, semicircle) or U-flat (narrow shallow floor
  // with proven vertical walls) — is measured from the
  // solid faces: centreline endpoints, width, depth,
  // profile, face. A top groove flies side A; a bottom
  // groove emits ENGRAVING_SIDE_B and plan synthesis
  // flies it only in a ready flip setup with flown
  // side-B work (it does not originate a flip alone),
  // else strips it + engraving_not_flown. It flies
  // only with a recorded tool matching the profile
  // (config/crib, never invented); no tool / angle
  // mismatch / groove wider than the tool / too
  // wide/deep for engraving / ambiguous pocket-vs-
  // engraving geometry are named engraving_not_flown/
  // ambiguous with the binding reason + remedy and the
  // THROUGH_CUT/pocket/post artifacts stand. A
  // v-carve-detected tapered pocket is never double-
  // flown (its wall faces are claimed before this
  // census reads them).
  interface EngravingDetection {
    layerName: string;
    record: EngravingRecord;
    faces: FaceRec[];
    pockets: PocketRec[];
    bottomFeatures: BottomFeature[];
  }
  const engravingDetections: EngravingDetection[] = [];
  const engravingFaces = new Set<FaceRec>();
  interface EngStrokeCand {
    profile: EngravingProfile;
    width: number;
    depth: number;
    included?: number;
    face: "top" | "bottom";
    points: [number, number][];
    arc?: EngravingArc;
    faces: FaceRec[];
    pocket?: PocketRec;
    /** Bottom U-flat floor's pocket-census artifact,
     * consumed when the groove flies (never double-
     * flown as a side-B pocket). */
    bottomFeature?: BottomFeature;
  }
  if (opts.engravingFly?.fly) {
    const engCfg = opts.engravingFly;
    const cands: EngStrokeCand[] = [];
    const named = new Set<string>();
    const nameOnce = (key: string, flag: string): void => {
      if (named.has(key)) return;
      named.add(key);
      flags.push(flag);
    };
    const r3e = (v: number) => pyRound(v, 3) + 0;
    // Face wire sample points projected on (u along,
    // v across): the fragment's extent intervals.
    const projIntervals = (
      face: FaceRec, ux: number, uy: number, vx: number, vy: number,
    ): { along: [number, number]; across: [number, number] } => {
      const pts = wireSamplePoints(kernel, face.outer);
      let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity;
      for (const p of pts) {
        const a = p.x * ux + p.y * uy;
        const c = p.x * vx + p.y * vy;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a);
        c0 = Math.min(c0, c); c1 = Math.max(c1, c);
      }
      // Wire samples skip endpoints; the bbox corners
      // bound the true extent for axis-aligned faces,
      // and the sample range is exact for the diagonal
      // strip corners the samples land on (edge starts).
      return { along: [a0, a1], across: [c0, c1] };
    };
    const mergeIntervals = (
      ivs: [number, number][], gap: number,
    ): [number, number][] => {
      const sorted = [...ivs].sort((a, b) => a[0] - b[0]);
      const out: [number, number][] = [];
      for (const iv of sorted) {
        const last = out[out.length - 1];
        if (last && iv[0] <= last[1] + gap) last[1] = Math.max(last[1], iv[1]);
        else out.push([...iv]);
      }
      return out;
    };
    const intersectIntervals = (
      a: [number, number][], b: [number, number][],
    ): [number, number][] => {
      const out: [number, number][] = [];
      for (const x of a) for (const y of b) {
        const lo = Math.max(x[0], y[0]);
        const hi = Math.min(x[1], y[1]);
        if (hi > lo) out.push([lo, hi]);
      }
      return mergeIntervals(out, 0.1);
    };
    // Stroke end-cap planes (a diagonal V groove's end
    // caps read as chamfer post entries): small plane
    // faces inside the groove band + Z span whose every
    // wire sample sits in the band — consumed with the
    // groove when it flies, like the arc end caps.
    const strokeEndCaps = (
      points: [number, number][], width: number, depth: number,
      face: "top" | "bottom",
    ): FaceRec[] => {
      const zLo = face === "top" ? zmax - depth : zmin;
      const zHi = face === "top" ? zmax : zmin + depth;
      const stroke = { points_mm: points, length_mm: 0 };
      return faces.filter((f) => {
        if (f.kind !== "plane") return false;
        if (f.bbox.zmin < zLo - 0.06 || f.bbox.zmax > zHi + 0.06) return false;
        if (f.area > (width + 0.5) * (depth + 0.5) * 2) return false;
        const pts = wireSamplePoints(kernel, f.outer);
        return pts.length > 0 && pts.every((q) =>
          engravingStrokeDistanceMm(stroke, q.x, q.y) <= width / 2 + 0.06);
      });
    };

    // -- V strokes: paired slanted plane groups.
    interface PlaneGroup {
      n: Vec3;
      faces: FaceRec[];
    }
    const planeGroups = new Map<string, PlaneGroup>();
    for (const info of nonprismInfo) {
      if (info.kind !== "chamfer") continue;
      const f = info.face;
      const n = f.normal;
      if (Math.abs(n.z) < 0.15 || Math.abs(n.z) > 0.98) continue;
      const d = n.x * f.center.x + n.y * f.center.y + n.z * f.center.z;
      const key = [n.x, n.y, n.z, d].map((v) => pyRound(v, 3)).join(",");
      const g = planeGroups.get(key) ?? { n, faces: [] };
      g.faces.push(f);
      planeGroups.set(key, g);
    }
    const groups = [...planeGroups.values()];
    const pairedGroups = new Set<PlaneGroup>();
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const A = groups[i]!;
        const B = groups[j]!;
        if (pairedGroups.has(A) || pairedGroups.has(B)) continue;
        const na = A.n;
        const nb = B.n;
        if (Math.sign(na.z) !== Math.sign(nb.z)) continue;
        if (Math.abs(Math.abs(na.z) - Math.abs(nb.z)) > 0.02) continue;
        const ha = Math.hypot(na.x, na.y);
        const hb = Math.hypot(nb.x, nb.y);
        if (ha < 0.15 || hb < 0.15) continue;
        // Horizontal normals opposite: the two walls of
        // one groove, not two same-side chamfers.
        if ((na.x * nb.x + na.y * nb.y) / (ha * hb) > -0.98) continue;
        const face: "top" | "bottom" = na.z > 0 ? "top" : "bottom";
        const allFaces = [...A.faces, ...B.faces];
        const zLo = Math.min(...allFaces.map((f) => f.bbox.zmin));
        const zHi = Math.max(...allFaces.map((f) => f.bbox.zmax));
        const depth = face === "top" ? zmax - zLo : zHi - zmin;
        const atFace = face === "top"
          ? Math.abs(zHi - zmax) <= 0.06
          : Math.abs(zLo - zmin) <= 0.06;
        if (!atFace || !(depth > 0.05) || depth > 4) continue;
        // Across direction = wall A's horizontal normal;
        // along = perpendicular.
        const vx = na.x / ha;
        const vy = na.y / ha;
        const ux = -vy;
        const uy = vx;
        const projA = A.faces.map((f) => projIntervals(f, ux, uy, vx, vy));
        const projB = B.faces.map((f) => projIntervals(f, ux, uy, vx, vy));
        const acrossA: [number, number] = [
          Math.min(...projA.map((p) => p.across[0])),
          Math.max(...projA.map((p) => p.across[1])),
        ];
        const acrossB: [number, number] = [
          Math.min(...projB.map((p) => p.across[0])),
          Math.max(...projB.map((p) => p.across[1])),
        ];
        const lo = Math.min(acrossA[0], acrossB[0]);
        const hi = Math.max(acrossA[1], acrossB[1]);
        const width = hi - lo;
        if (!(width > 0.1) || width > 8) continue;
        // Apex adjacency: the two wall strips meet at
        // the centreline (V) or leave a flat floor gap
        // (trapezoid — v-carve/pocket territory).
        const innerA = acrossA[0] <= acrossB[0] ? acrossA[1] : acrossA[0];
        const innerB = acrossA[0] <= acrossB[0] ? acrossB[0] : acrossB[1];
        const gap = Math.abs(innerB - innerA);
        const overlaps = intersectIntervals(
          mergeIntervals(projA.map((p) => p.along), 0.1),
          mergeIntervals(projB.map((p) => p.along), 0.1),
        ).filter(([a, b]) => b - a >= Math.max(3, 2.5 * width));
        if (!overlaps.length) continue;
        const centreAcross = (lo + hi) / 2;
        const ptAt = (along: number): [number, number] => [
          r3e(ux * along + vx * centreAcross),
          r3e(uy * along + vy * centreAcross),
        ];
        if (gap > 0.08) {
          // Flat-floor tapered channel: ambiguous
          // pocket-vs-engraving, v-carve-owned when its
          // walls match a sane bit — never double-flown.
          if (width <= ENGRAVING_MAX_WIDTH_MM + 0.5 && depth <= ENGRAVING_MAX_DEPTH_MM + 0.5) {
            const [a, b] = overlaps[0]!;
            nameOnce(
              `trap-${ptAt(a).join(",")}`,
              `engraving_ambiguous: tapered flat-floor channel width ${fmt(width)} mm depth ${fmt(depth)} mm ` +
              `at (${fmt(ptAt(a)[0])},${fmt(ptAt(a)[1])})-(${fmt(ptAt(b)[0])},${fmt(ptAt(b)[1])}) on the ${face} face — ` +
              `pocket/v-carve geometry, not a V/U engraving stroke; NOT FLOWN as engraving (named, not guessed; ` +
              `the v-carve/pocket classification stands, never double-flown)`,
            );
            pairedGroups.add(A);
            pairedGroups.add(B);
          }
          continue;
        }
        const included = 2 * Math.atan2(width / 2, depth) * 180 / Math.PI;
        // Wall-angle consistency with the face normals:
        // a pair whose planes do not meet at the
        // measured apex is two chamfers, not a groove.
        const wallIncluded = 2 * Math.atan2(ha, Math.abs(na.z)) * 180 / Math.PI;
        if (Math.abs(wallIncluded - included) > 4) continue;
        pairedGroups.add(A);
        pairedGroups.add(B);
        for (const [a, b] of overlaps) {
          const points: [number, number][] = [ptAt(a), ptAt(b)];
          cands.push({
            profile: "v",
            width: r3e(width),
            depth: r3e(depth),
            included: r3e(included),
            face,
            points,
            faces: [...allFaces, ...strokeEndCaps(points, width, depth, face)],
          });
        }
      }
    }

    // -- U-round strokes: horizontal-axis cylinder faces.
    interface CylGroup {
      r: number;
      ux: number;
      uy: number;
      centreAcross: number;
      axisZ: number;
      faces: FaceRec[];
      along: [number, number][];
    }
    const cylGroups = new Map<string, CylGroup>();
    for (const info of nonprismInfo) {
      if (info.kind !== "fillet" || typeof info.radius !== "number") continue;
      const f = info.face;
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "cylinder") continue;
      const ax = data.axis;
      if (Math.abs(ax.z) > 0.02) continue;
      const r = data.radius;
      if (!(r > 0.05) || r > 4) continue;
      let ux = ax.x;
      let uy = ax.y;
      const ul = Math.hypot(ux, uy);
      if (ul < 0.9) continue;
      ux /= ul; uy /= ul;
      if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) { ux = -ux; uy = -uy; }
      const vx = -uy;
      const vy = ux;
      const loc = data.location;
      const centreAcross = loc.x * vx + loc.y * vy;
      const key = [r, ux, uy, centreAcross, loc.z]
        .map((v) => pyRound(v, 3)).join(",");
      const g = cylGroups.get(key) ?? {
        r, ux, uy, centreAcross, axisZ: loc.z, faces: [], along: [],
      };
      g.faces.push(f);
      g.along.push(projIntervals(f, ux, uy, vx, vy).along);
      cylGroups.set(key, g);
    }
    for (const g of cylGroups.values()) {
      const zLo = Math.min(...g.faces.map((f) => f.bbox.zmin));
      const zHi = Math.max(...g.faces.map((f) => f.bbox.zmax));
      const top = Math.abs(zHi - zmax) <= 0.06 && Math.abs(g.axisZ - zmax) <= 0.06;
      const bottom = Math.abs(zLo - zmin) <= 0.06 && Math.abs(g.axisZ - zmin) <= 0.06;
      if (!top && !bottom) continue;
      const width = 2 * g.r;
      const depth = top ? zmax - zLo : zHi - zmin;
      if (Math.abs(depth - g.r) > 0.08) continue;
      const vx = -g.uy;
      const vy = g.ux;
      const ptAt = (along: number): [number, number] => [
        r3e(g.ux * along + vx * g.centreAcross),
        r3e(g.uy * along + vy * g.centreAcross),
      ];
      for (const [a, b] of mergeIntervals(g.along, 0.1)) {
        if (b - a < Math.max(3, 2.5 * width)) continue;
        const points: [number, number][] = [ptAt(a), ptAt(b)];
        cands.push({
          profile: "u-round",
          width: r3e(width),
          depth: r3e(depth),
          face: top ? "top" : "bottom",
          points,
          faces: [...g.faces, ...strokeEndCaps(
            points, width, depth, top ? "top" : "bottom")],
        });
      }
    }

    // -- U-flat strokes: narrow shallow pocket floors.
    for (const p of pockets) {
      if (p.suppressed || p.start > 0.01 || p.inner.length) continue;
      if (!(p.depth > 0.05) || p.depth > 4) continue;
      if (p.poly.length < 4) continue;
      // Principal axis from the longest straight floor
      // edge (segment list, not sample poly: the sample
      // wrap segment cuts across the rectangle).
      let ux = 1, uy = 0, bestLen = 0;
      for (const seg of p.segs) {
        if (seg.kind !== "line") continue;
        const len = Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y);
        if (len > bestLen) {
          bestLen = len;
          ux = (seg.p2.x - seg.p1.x) / len;
          uy = (seg.p2.y - seg.p1.y) / len;
        }
      }
      if (bestLen <= 0) continue;
      const vx = -uy;
      const vy = ux;
      let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity;
      for (const q of p.poly) {
        const a = q.x * ux + q.y * uy;
        const c = q.x * vx + q.y * vy;
        a0 = Math.min(a0, a); a1 = Math.max(a1, a);
        c0 = Math.min(c0, c); c1 = Math.max(c1, c);
      }
      const length = a1 - a0;
      const width = c1 - c0;
      if (!(width > 0.1) || width > 8) continue;
      if (length < Math.max(6, 3 * width)) continue;
      // Rectangular channel proof: floor area is the
      // length x width rectangle (an L/T floor is a
      // pocket shape, not one stroke).
      const area = Math.abs(polyArea(p.poly));
      if (Math.abs(area - length * width) > 0.05 * length * width + 0.05) continue;
      const centreAcross = (c0 + c1) / 2;
      const ptAt = (along: number): [number, number] => [
        r3e(ux * along + vx * centreAcross),
        r3e(uy * along + vy * centreAcross),
      ];
      if (width > ENGRAVING_MAX_WIDTH_MM || p.depth > ENGRAVING_MAX_DEPTH_MM) {
        nameOnce(
          `wide-${ptAt(a0).join(",")}`,
          `engraving_ambiguous: shallow channel width ${fmt(width)} mm depth ${fmt(p.depth)} mm ` +
          `at (${fmt(ptAt(a0)[0])},${fmt(ptAt(a0)[1])})-(${fmt(ptAt(a1)[0])},${fmt(ptAt(a1)[1])}) — ` +
          `wider/deeper than an engraving stroke (bound width ${ENGRAVING_MAX_WIDTH_MM} mm, depth ${ENGRAVING_MAX_DEPTH_MM} mm), ` +
          `ambiguous pocket-vs-engraving geometry; NOT FLOWN as engraving, the pocket classification stands (named, not guessed)`,
        );
        continue;
      }
      cands.push({
        profile: "u-flat",
        width: r3e(width),
        depth: r3e(p.depth),
        face: "top",
        points: [ptAt(a0), ptAt(a1)],
        faces: [p.face],
        pocket: p,
      });
    }

    // -- Arc strokes (v428arcengraving): the same V/U
    // groove swept along a circular centreline. V walls
    // are paired vertical-axis cones apex-adjacent at
    // the centreline radius; U-round is a torus centred
    // on the face; U-flat is an annular-sector pocket
    // floor. A single cone (circular chamfer ring,
    // countersink, tapered pocket) never pairs, so
    // chamfer rings/countersinks stay their own work;
    // a cone pair leaving a flat annular floor is the
    // trapezoid channel — ambiguous, pocket/v-carve
    // territory, never double-flown.
    const normDegE = (d: number): number => ((d % 360) + 360) % 360;
    // Angular span of a face about (cx,cy) from dense
    // wire samples: the exterior gap is the largest
    // gap between consecutive sample angles.
    const faceArcSpan = (
      face: FaceRec, cx: number, cy: number,
    ): { start: number; sweep: number } => {
      const angles = wireSamplePoints(kernel, face.outer, 72)
        .map((q) => normDegE(Math.atan2(q.y - cy, q.x - cx) * 180 / Math.PI))
        .sort((a, b) => a - b);
      let bestGap = -1;
      let start = angles[0] ?? 0;
      for (let i = 0; i < angles.length; i++) {
        const cur = angles[i]!;
        const next = angles[(i + 1) % angles.length]!;
        const gap = normDegE(next - cur);
        if (gap > bestGap) {
          bestGap = gap;
          start = next;
        }
      }
      // A gap no larger than the sample spacing is a
      // closed ring.
      if (bestGap <= 6) return { start: 0, sweep: 360 };
      return { start, sweep: 360 - bestGap };
    };
    const arcStrokeOf = (
      cx: number, cy: number, radius: number,
      start: number, sweep: number,
    ): { arc: EngravingArc; points: [number, number][] } => {
      const arc: EngravingArc = {
        centre_mm: [r3e(cx), r3e(cy)],
        radius_mm: r3e(radius),
        start_deg: r3e(normDegE(start)),
        end_deg: r3e(normDegE(start + sweep)),
        sweep_deg: r3e(sweep),
      };
      const pt = (deg: number): [number, number] => [
        r3e(cx + radius * Math.cos(deg * Math.PI / 180)),
        r3e(cy + radius * Math.sin(deg * Math.PI / 180)),
      ];
      return { arc, points: [pt(start), pt(start + sweep)] };
    };
    // Radial end-cap planes of an arc groove (their
    // tangential normals read as chamfer post entries):
    // small plane faces inside the groove band + Z span
    // whose every wire sample sits in the band.
    const arcEndCaps = (
      cx: number, cy: number, radius: number, halfW: number,
      start: number, sweep: number, zLo: number, zHi: number,
    ): FaceRec[] => faces.filter((f) => {
      if (f.kind !== "plane") return false;
      if (f.bbox.zmin < zLo - 0.06 || f.bbox.zmax > zHi + 0.06) return false;
      if (f.area > (2 * halfW + 0.5) * (zHi - zLo + 0.5) * 2) return false;
      const pts = wireSamplePoints(kernel, f.outer);
      return pts.length > 0 && pts.every((q) => {
        const rho = Math.hypot(q.x - cx, q.y - cy);
        if (Math.abs(rho - radius) > halfW + 0.06) return false;
        if (sweep >= 360) return true;
        const rel = normDegE(
          Math.atan2(q.y - cy, q.x - cx) * 180 / Math.PI - start);
        return rel <= sweep + 3 || rel >= 357;
      });
    });

    // V arc: paired vertical-axis cones.
    interface ConeCand {
      face: FaceRec;
      cx: number; cy: number;
      side: "top" | "bottom";
      zLo: number; zHi: number; depth: number;
      rFace: number; rApex: number; semiDeg: number;
      start: number; sweep: number;
    }
    const coneCands: ConeCand[] = [];
    for (const info of nonprismInfo) {
      if (info.kind !== "taper") continue;
      const f = info.face;
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "cone") continue;
      if (Math.abs(Math.abs(data.axis.z) - 1) > 0.02) continue;
      const zLo = f.bbox.zmin;
      const zHi = f.bbox.zmax;
      const depth = zHi - zLo;
      if (!(depth > 0.05) || depth > 4) continue;
      const top = Math.abs(zHi - zmax) <= 0.06;
      const bottom = Math.abs(zLo - zmin) <= 0.06;
      if (!top && !bottom) continue;
      const radiusAt = (z: number): number =>
        data.refRadius +
        (z - data.location.z) * data.axis.z * Math.tan(data.semiAngle);
      const rFace = radiusAt(top ? zmax : zmin);
      const rApex = radiusAt(top ? zLo : zHi);
      if (!(rFace > 0.05) || !(rApex > 0.05)) continue;
      const span = faceArcSpan(f, data.location.x, data.location.y);
      coneCands.push({
        face: f, cx: data.location.x, cy: data.location.y,
        side: top ? "top" : "bottom",
        zLo, zHi, depth, rFace, rApex,
        semiDeg: Math.abs(data.semiAngle * 180 / Math.PI),
        start: span.start, sweep: span.sweep,
      });
    }
    const pairedCones = new Set<ConeCand>();
    for (let i = 0; i < coneCands.length; i++) {
      for (let j = i + 1; j < coneCands.length; j++) {
        const A = coneCands[i]!;
        const B = coneCands[j]!;
        if (pairedCones.has(A) || pairedCones.has(B)) continue;
        if (A.side !== B.side) continue;
        if (Math.hypot(A.cx - B.cx, A.cy - B.cy) > 0.06) continue;
        if (Math.abs(A.depth - B.depth) > 0.06) continue;
        if (Math.abs(A.zLo - B.zLo) > 0.06 ||
            Math.abs(A.zHi - B.zHi) > 0.06) continue;
        const startDiff = Math.min(
          normDegE(A.start - B.start), normDegE(B.start - A.start));
        if (A.sweep < 360 && (startDiff > 2 ||
            Math.abs(A.sweep - B.sweep) > 2)) continue;
        const width = Math.abs(A.rFace - B.rFace);
        if (!(width > 0.1) || width > 8) continue;
        const depth = (A.depth + B.depth) / 2;
        const gap = Math.abs(A.rApex - B.rApex);
        const radius = (A.rApex + B.rApex) / 2;
        const start = A.start;
        const sweep = Math.min(A.sweep, B.sweep);
        if (gap > 0.08) {
          // Flat annular floor between the walls:
          // trapezoid channel, ambiguous pocket-vs-
          // engraving — named only with the floor face
          // proven at the apex Z between the wall radii
          // (two unrelated chamfer rings leave their land
          // at the face, not a floor at the apex Z).
          const apexZ = A.side === "top" ? A.zLo : A.zHi;
          const r0 = Math.min(A.rApex, B.rApex);
          const r1 = Math.max(A.rApex, B.rApex);
          const floor = planarZ.some(({ z, face }) =>
            Math.abs(z - apexZ) <= 0.06 &&
            wireSamplePoints(kernel, face.outer).some((q) => {
              const rho = Math.hypot(q.x - A.cx, q.y - A.cy);
              return rho >= r0 - 0.06 && rho <= r1 + 0.06;
            }));
          if (floor &&
              width <= ENGRAVING_MAX_WIDTH_MM + 0.5 &&
              depth <= ENGRAVING_MAX_DEPTH_MM + 0.5) {
            nameOnce(
              `arc-trap-${r3e(A.cx)},${r3e(A.cy)},${r3e(radius)}`,
              `engraving_ambiguous: tapered flat-floor arc channel width ${fmt(width)} mm depth ${fmt(depth)} mm ` +
              `centre (${fmt(A.cx)},${fmt(A.cy)}) radius ${fmt(radius)} mm sweep ${fmt(sweep)} deg on the ${A.side} face — ` +
              `pocket/v-carve geometry, not a V/U engraving stroke; NOT FLOWN as engraving (named, not guessed; ` +
              `the v-carve/pocket classification stands, never double-flown)`,
            );
            pairedCones.add(A);
            pairedCones.add(B);
          }
          continue;
        }
        const included = 2 * Math.atan2(width / 2, depth) * 180 / Math.PI;
        const wallIncluded = 2 * (90 - A.semiDeg);
        if (Math.abs(wallIncluded - included) > 4) continue;
        pairedCones.add(A);
        pairedCones.add(B);
        const { arc, points } = arcStrokeOf(A.cx, A.cy, radius, start, sweep);
        cands.push({
          profile: "v",
          width: r3e(width),
          depth: r3e(depth),
          included: r3e(included),
          face: A.side,
          points,
          arc,
          faces: [A.face, B.face, ...arcEndCaps(
            A.cx, A.cy, radius, width / 2, start, sweep, A.zLo, A.zHi)],
        });
      }
    }

    // U-round arc: torus centred on the face (a
    // roundover torus centres one minor radius below
    // the face; a pocket-floor fillet torus centres at
    // the floor — neither matches).
    for (const info of nonprismInfo) {
      if (info.kind !== "fillet" || info.majorRadius === undefined) continue;
      const f = info.face;
      const data = kernel.surfaceData(f.handle);
      if (data.kind !== "torus") continue;
      if (Math.abs(Math.abs(data.axis.z) - 1) > 0.02) continue;
      const r = data.minorRadius;
      if (!(r > 0.05) || r > 4) continue;
      const top = Math.abs(data.location.z - zmax) <= 0.06 &&
        Math.abs(f.bbox.zmin - (zmax - r)) <= 0.08;
      const bottom = Math.abs(data.location.z - zmin) <= 0.06 &&
        Math.abs(f.bbox.zmax - (zmin + r)) <= 0.08;
      if (!top && !bottom) continue;
      const span = faceArcSpan(f, data.location.x, data.location.y);
      const { arc, points } = arcStrokeOf(
        data.location.x, data.location.y, data.majorRadius,
        span.start, span.sweep);
      cands.push({
        profile: "u-round",
        width: r3e(2 * r),
        depth: r3e(r),
        face: top ? "top" : "bottom",
        points,
        arc,
        faces: [f, ...arcEndCaps(
          data.location.x, data.location.y, data.majorRadius, r,
          span.start, span.sweep, f.bbox.zmin, f.bbox.zmax)],
      });
    }

    // U-flat arc: annular-sector (or full annulus)
    // pocket floor — two concentric arc/circle segs.
    for (const p of pockets) {
      // A suppressed annular floor still censuses: the
      // radial end-cap planes read as non-vertical walls
      // and suppress the pocket (the artifact this slice
      // consumes when flown) — but a v-carve-detected
      // pocket is v-carve-owned, never double-flown, and
      // the vertical cylinder walls at both ring radii
      // must prove the U-flat profile (a trapezoid floor
      // between cone walls has none).
      if (p.start > 0.01 || !(p.depth > 0.05) || p.depth > 4) continue;
      if (vcarveDetectedPockets.has(p)) continue;
      const rings = [...p.segs, ...p.inner.flat()]
        .filter((seg) => seg.kind === "arc" || seg.kind === "circle");
      if (rings.length !== 2) continue;
      if (p.segs.some((seg) => seg.kind === "poly")) continue;
      const ringOf = (seg: (typeof rings)[number]):
        { c: Pt; r: number; a0?: number; a1?: number } =>
        seg.kind === "arc"
          ? { c: seg.c, r: seg.r, a0: seg.a0, a1: seg.a1 }
          : { c: seg.c, r: seg.r };
      const rA = ringOf(rings[0]!);
      const rB = ringOf(rings[1]!);
      if (Math.hypot(rA.c.x - rB.c.x, rA.c.y - rB.c.y) > 0.06) continue;
      const width = Math.abs(rA.r - rB.r);
      if (!(width > 0.1) || width > 8) continue;
      const radius = (rA.r + rB.r) / 2;
      const sweepOf = (seg: { a0?: number; a1?: number }): number =>
        seg.a0 === undefined || seg.a1 === undefined
          ? 360
          : normDegE(seg.a1 - seg.a0) || 360;
      const sweep = Math.min(sweepOf(rA), sweepOf(rB));
      if (Math.abs(sweepOf(rA) - sweepOf(rB)) > 2) continue;
      const wallAt = (r: number): boolean => cylZ.some((c) =>
        Math.hypot(c.cx - rA.c.x, c.cy - rA.c.y) <= 0.06 &&
        Math.abs(c.r - r) <= 0.06 &&
        Math.abs(c.z0 - p.z) <= 0.06 && Math.abs(c.z1 - zmax) <= 0.06);
      if (!wallAt(rA.r) || !wallAt(rB.r)) continue;
      const start = (rA.r > rB.r ? rA : rB).a0 ?? 0;
      const arcLen = radius * sweep * Math.PI / 180;
      if (width > ENGRAVING_MAX_WIDTH_MM ||
          p.depth > ENGRAVING_MAX_DEPTH_MM) {
        if (arcLen >= Math.max(6, 3 * width)) {
          nameOnce(
            `arc-wide-${r3e(rA.c.x)},${r3e(rA.c.y)},${r3e(radius)}`,
            `engraving_ambiguous: shallow arc channel width ${fmt(width)} mm depth ${fmt(p.depth)} mm ` +
            `centre (${fmt(rA.c.x)},${fmt(rA.c.y)}) radius ${fmt(radius)} mm sweep ${fmt(sweep)} deg — ` +
            `wider/deeper than an engraving stroke (bound width ${ENGRAVING_MAX_WIDTH_MM} mm, depth ${ENGRAVING_MAX_DEPTH_MM} mm), ` +
            `ambiguous pocket-vs-engraving geometry; NOT FLOWN as engraving, the pocket classification stands (named, not guessed)`,
          );
        }
        continue;
      }
      const { arc, points } = arcStrokeOf(rA.c.x, rA.c.y, radius, start, sweep);
      cands.push({
        profile: "u-flat",
        width: r3e(width),
        depth: r3e(p.depth),
        face: "top",
        points,
        arc,
        faces: [p.face, ...arcEndCaps(
          rA.c.x, rA.c.y, radius, width / 2, start, sweep,
          p.z, p.z + p.depth)],
        pocket: p,
      });
    }

    // -- Bottom U-flat strokes (v428bottomengraving):
    // the groove floor is a -Z planar face the bottom
    // census already recorded as a pocket feature. A
    // narrow shallow rectangular floor with proven
    // vertical long walls (a trapezoid floor's walls
    // are slanted — no vertical side walls, ambiguous
    // above) or an annular-sector floor with proven
    // vertical cylinder walls at both ring radii is a
    // bottom engraving stroke; its census artifact is
    // consumed when flown, never double-flown as a
    // side-B pocket. Wide/deep channels stay pocket-
    // owned, named ambiguous like the top form.
    const bottomFeatureFor = (
      bbox: [number, number, number, number], depth: number,
    ): BottomFeature | undefined => bottomFeatures.find((bf) =>
      bf.type === "pocket" &&
      Math.abs(bf.depth_mm - depth) <= 0.06 &&
      Math.abs(bf.footprint_mm[0] - bbox[0]) <= 0.06 &&
      Math.abs(bf.footprint_mm[1] - bbox[1]) <= 0.06 &&
      Math.abs(bf.footprint_mm[2] - bbox[2]) <= 0.06 &&
      Math.abs(bf.footprint_mm[3] - bbox[3]) <= 0.06);
    for (const { z, faces: fs } of zLevels) {
      const depth = z - zmin;
      if (!(depth > 0.05) || depth > 4) continue;
      for (const f of fs) {
        if (f.normal.z > -0.5 || f.inners.length) continue;
        if (isHoleBottom(f)) continue;
        const fb = f.bbox;
        const bbox: [number, number, number, number] =
          [fb.xmin, fb.ymin, fb.xmax, fb.ymax];
        // Annular-sector floor: two concentric arc/circle
        // segs (the top U-flat arc proof, mirrored).
        const segs = wireSegments(kernel, f.outer);
        const rings = segs.filter(
          (seg) => seg.kind === "arc" || seg.kind === "circle");
        if (rings.length === 2 && !segs.some((seg) => seg.kind === "poly")) {
          const ringOf = (seg: (typeof rings)[number]):
            { c: Pt; r: number; a0?: number; a1?: number } =>
            seg.kind === "arc"
              ? { c: seg.c, r: seg.r, a0: seg.a0, a1: seg.a1 }
              : { c: seg.c, r: seg.r };
          const rA = ringOf(rings[0]!);
          const rB = ringOf(rings[1]!);
          if (Math.hypot(rA.c.x - rB.c.x, rA.c.y - rB.c.y) > 0.06) continue;
          const width = Math.abs(rA.r - rB.r);
          if (!(width > 0.1) || width > 8) continue;
          const radius = (rA.r + rB.r) / 2;
          const sweepOf = (seg: { a0?: number; a1?: number }): number =>
            seg.a0 === undefined || seg.a1 === undefined
              ? 360
              : normDegE(seg.a1 - seg.a0) || 360;
          const sweep = Math.min(sweepOf(rA), sweepOf(rB));
          if (Math.abs(sweepOf(rA) - sweepOf(rB)) > 2) continue;
          const wallAt = (r: number): boolean => cylZ.some((c) =>
            Math.hypot(c.cx - rA.c.x, c.cy - rA.c.y) <= 0.06 &&
            Math.abs(c.r - r) <= 0.06 &&
            Math.abs(c.z0 - zmin) <= 0.06 && Math.abs(c.z1 - z) <= 0.06);
          if (!wallAt(rA.r) || !wallAt(rB.r)) continue;
          const start = (rA.r > rB.r ? rA : rB).a0 ?? 0;
          const arcLen = radius * sweep * Math.PI / 180;
          if (width > ENGRAVING_MAX_WIDTH_MM ||
              depth > ENGRAVING_MAX_DEPTH_MM) {
            if (arcLen >= Math.max(6, 3 * width)) {
              nameOnce(
                `arc-wide-bottom-${r3e(rA.c.x)},${r3e(rA.c.y)},${r3e(radius)}`,
                `engraving_ambiguous: shallow arc channel width ${fmt(width)} mm depth ${fmt(depth)} mm ` +
                `centre (${fmt(rA.c.x)},${fmt(rA.c.y)}) radius ${fmt(radius)} mm sweep ${fmt(sweep)} deg on the bottom face — ` +
                `wider/deeper than an engraving stroke (bound width ${ENGRAVING_MAX_WIDTH_MM} mm, depth ${ENGRAVING_MAX_DEPTH_MM} mm), ` +
                `ambiguous pocket-vs-engraving geometry; NOT FLOWN as engraving, the bottom pocket census stands (named, not guessed)`,
              );
            }
            continue;
          }
          const { arc, points } = arcStrokeOf(rA.c.x, rA.c.y, radius, start, sweep);
          const bf = bottomFeatureFor(bbox, depth);
          cands.push({
            profile: "u-flat",
            width: r3e(width),
            depth: r3e(depth),
            face: "bottom",
            points,
            arc,
            faces: [f, ...arcEndCaps(
              rA.c.x, rA.c.y, radius, width / 2, start, sweep, zmin, z)],
            ...(bf ? { bottomFeature: bf } : {}),
          });
          continue;
        }
        // Straight rectangular channel floor.
        const poly = wireSamplePoints(kernel, f.outer);
        if (poly.length < 4) continue;
        let ux = 1, uy = 0, bestLen = 0;
        for (const seg of segs) {
          if (seg.kind !== "line") continue;
          const len = Math.hypot(seg.p2.x - seg.p1.x, seg.p2.y - seg.p1.y);
          if (len > bestLen) {
            bestLen = len;
            ux = (seg.p2.x - seg.p1.x) / len;
            uy = (seg.p2.y - seg.p1.y) / len;
          }
        }
        if (bestLen <= 0) continue;
        const vx = -uy;
        const vy = ux;
        let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity;
        for (const q of poly) {
          const a = q.x * ux + q.y * uy;
          const c = q.x * vx + q.y * vy;
          a0 = Math.min(a0, a); a1 = Math.max(a1, a);
          c0 = Math.min(c0, c); c1 = Math.max(c1, c);
        }
        const length = a1 - a0;
        const width = c1 - c0;
        if (!(width > 0.1) || width > 8) continue;
        if (length < Math.max(6, 3 * width)) continue;
        const area = Math.abs(polyArea(poly));
        if (Math.abs(area - length * width) > 0.05 * length * width + 0.05) continue;
        // Vertical long-wall proof: a vertical plane face
        // spanning bottom face -> floor on each long side
        // (centre across at the side line, centre along
        // inside the stroke). Slanted trapezoid walls
        // have no such faces.
        const centreAcross = (c0 + c1) / 2;
        const wallOnSide = (sideAcross: number): boolean =>
          faces.some((w) =>
            w.kind === "plane" && Math.abs(w.normal.z) < 0.05 &&
            Math.abs(w.bbox.zmin - zmin) <= 0.06 &&
            Math.abs(w.bbox.zmax - z) <= 0.06 &&
            Math.abs((w.center.x * vx + w.center.y * vy) - sideAcross) <= 0.06 &&
            (w.center.x * ux + w.center.y * uy) >= a0 - 0.06 &&
            (w.center.x * ux + w.center.y * uy) <= a1 + 0.06);
        if (!wallOnSide(c0) || !wallOnSide(c1)) continue;
        const ptAt = (along: number): [number, number] => [
          r3e(ux * along + vx * centreAcross),
          r3e(uy * along + vy * centreAcross),
        ];
        if (width > ENGRAVING_MAX_WIDTH_MM ||
            depth > ENGRAVING_MAX_DEPTH_MM) {
          nameOnce(
            `wide-bottom-${ptAt(a0).join(",")}`,
            `engraving_ambiguous: shallow channel width ${fmt(width)} mm depth ${fmt(depth)} mm ` +
            `at (${fmt(ptAt(a0)[0])},${fmt(ptAt(a0)[1])})-(${fmt(ptAt(a1)[0])},${fmt(ptAt(a1)[1])}) on the bottom face — ` +
            `wider/deeper than an engraving stroke (bound width ${ENGRAVING_MAX_WIDTH_MM} mm, depth ${ENGRAVING_MAX_DEPTH_MM} mm), ` +
            `ambiguous pocket-vs-engraving geometry; NOT FLOWN as engraving, the bottom pocket census stands (named, not guessed)`,
          );
          continue;
        }
        const bf = bottomFeatureFor(bbox, depth);
        cands.push({
          profile: "u-flat",
          width: r3e(width),
          depth: r3e(depth),
          face: "bottom",
          points: [ptAt(a0), ptAt(a1)],
          faces: [f],
          ...(bf ? { bottomFeature: bf } : {}),
        });
      }
    }

    // Dedupe identical stroke candidates (a split torus
    // face measures the same bottom U-round arc twice):
    // one physical stroke, faces merged for artifact
    // consumption.
    {
      const seen = new Map<string, EngStrokeCand>();
      for (const c of cands) {
        const key = [
          c.profile, c.width, c.depth, c.included ?? "", c.face,
          c.points.flat().join(","),
          c.arc
            ? [c.arc.centre_mm.join(","), c.arc.radius_mm,
               c.arc.start_deg, c.arc.sweep_deg].join(",")
            : "",
        ].join("|");
        const prev = seen.get(key);
        if (prev) {
          for (const f of c.faces) {
            if (!prev.faces.includes(f)) prev.faces.push(f);
          }
          if (!prev.bottomFeature && c.bottomFeature) {
            prev.bottomFeature = c.bottomFeature;
          }
        } else {
          seen.set(key, c);
        }
      }
      cands.length = 0;
      cands.push(...seen.values());
    }

    // -- Group strokes by spec, select the recorded
    // tool, fly or name not-flown.
    const specKey = (c: EngStrokeCand): string =>
      [c.profile, c.width, c.depth, c.included ?? "", c.face].join("|");
    const bySpec = new Map<string, EngStrokeCand[]>();
    for (const c of cands) {
      const lst = bySpec.get(specKey(c)) ?? [];
      lst.push(c);
      bySpec.set(specKey(c), lst);
    }
    let layerSeq = 0;
    for (const lst of bySpec.values()) {
      const c0 = lst[0]!;
      const strokeText = lst.map((c, i) => c.arc
        ? `arc stroke ${i + 1} centre (${fmt(c.arc.centre_mm[0])},${fmt(c.arc.centre_mm[1])}) ` +
          `radius ${fmt(c.arc.radius_mm)} mm start ${fmt(c.arc.start_deg)} deg ` +
          `end ${fmt(c.arc.end_deg)} deg sweep ${fmt(Math.abs(c.arc.sweep_deg))} deg`
        : `stroke ${i + 1} (${fmt(c.points[0]![0])},${fmt(c.points[0]![1])})-` +
          `(${fmt(c.points[c.points.length - 1]![0])},${fmt(c.points[c.points.length - 1]![1])})`,
      ).join("; ");
      const measured =
        `${lst.length} ${c0.profile === "v" ? "V" : c0.profile} groove stroke(s) ` +
        `width ${fmt(c0.width)} mm depth ${fmt(c0.depth)} mm` +
        (c0.included !== undefined ? ` included angle ${pyFormatFixed(c0.included, 1)} deg` : "") +
        ` on the ${c0.face} face: ${strokeText}`;
      const notFlown = (why: string): void => {
        flags.push(
          `engraving_not_flown: ${measured} — NOT FLOWN: ${why}; ` +
          `the groove artifacts (through-cut/pocket/post-processing) stand, never guessed`,
        );
      };
      if (c0.width > ENGRAVING_MAX_WIDTH_MM || c0.depth > ENGRAVING_MAX_DEPTH_MM) {
        notFlown(
          `groove is too ${c0.width > ENGRAVING_MAX_WIDTH_MM ? "wide" : "deep"} for engraving ` +
          `(bound width ${ENGRAVING_MAX_WIDTH_MM} mm, depth ${ENGRAVING_MAX_DEPTH_MM} mm) — ` +
          `this is pocket/v-carve work; remodel narrower/shallower or cut it as a pocket/v-carve`,
        );
        continue;
      }
      const shortArc = lst.find((c) => c.arc &&
        engravingStrokeLengthMm(c.points, c.arc) <
          Math.max(3, 2.5 * c0.width) - 0.08);
      if (shortArc?.arc) {
        notFlown(
          `arc sweep ${fmt(Math.abs(shortArc.arc.sweep_deg))} deg at radius ${fmt(shortArc.arc.radius_mm)} mm is too short to engrave ` +
          `(centreline ${fmt(engravingStrokeLengthMm(shortArc.points, shortArc.arc))} mm) — ` +
          `remodel a longer stroke or engrave it by hand`,
        );
        continue;
      }
      // Opening-wire proof: an inner wire on the
      // groove's own face that partly follows these
      // strokes and partly leaves them (groove merged
      // into a pocket/profile/hole opening) is
      // ambiguous — never flown over the merge.
      const halfW = c0.width / 2;
      const distToStrokes = (x: number, y: number): number =>
        Math.min(...lst.map((c) => engravingStrokeDistanceMm(
          { points_mm: c.points, length_mm: 0, ...(c.arc ? { arc: c.arc } : {}) },
          x, y)));
      let mergedOpening = false;
      const faceInners = c0.face === "bottom"
        ? bottomFaces.flatMap((f) => f.inners)
        : topInner;
      for (const w of faceInners) {
        const poly = wireSamplePoints(kernel, w);
        if (!poly.length) continue;
        const near = poly.filter((q) => distToStrokes(q.x, q.y) <= halfW + 0.06).length;
        if (near > 0 && near < poly.length) {
          // A pocket opening merely touching a stroke
          // end is not a merge; a merged opening shares
          // a run of boundary with the groove.
          if (near >= 3) mergedOpening = true;
        }
      }
      if (mergedOpening) {
        flags.push(
          `engraving_ambiguous: ${measured} — the groove opening merges with another ${c0.face}-face opening ` +
          `(pocket/profile/hole), so the stroke boundary cannot be proven from the solid; NOT FLOWN (named, not guessed)`,
        );
        continue;
      }
      // Recorded tool selection (never invented).
      let tool: {
        kind: EngravingToolKind; dia: number; angle?: number; source: string;
      } | null = null;
      let toolWhy: string | null = null;
      if (c0.profile === "v") {
        const sel = selectVBit({
          cfg: engCfg,
          included: c0.included!,
          needRadius: () => c0.width / 2,
          feature: `engraving groove width ${fmt(c0.width)} mm`,
          configKey: "engraving",
          reachPhrase: () => `groove half-width ${fmt(c0.width / 2)} mm`,
        });
        if (sel.tool) {
          tool = {
            kind: "v-bit", dia: sel.tool.dia,
            angle: sel.tool.angle, source: sel.tool.source,
          };
        } else {
          toolWhy = sel.notFlown;
        }
      } else if (c0.profile === "u-round") {
        if (typeof engCfg.ball_dia_mm === "number") {
          if (Math.abs(engCfg.ball_dia_mm - c0.width) <= 0.08) {
            tool = { kind: "ball-nose", dia: engCfg.ball_dia_mm, source: "config" };
          } else {
            toolWhy =
              `config ball dia ${fmt(engCfg.ball_dia_mm)} mm does not match the U-round groove width ${fmt(c0.width)} mm — ` +
              `name a radius-matched ball in config engraving.ball_dia_mm or record one in the tool crib`;
          }
        } else {
          const cribBall = (opts.toolCrib?.tools ?? [])
            .filter((t) => t.kind === "ball-nose" && Math.abs(t.dia_mm - c0.width) <= 0.08)
            .sort((x, y) => x.dia_mm - y.dia_mm)[0];
          if (cribBall) {
            tool = {
              kind: "ball-nose", dia: cribBall.dia_mm,
              source: `tool crib ${cribBall.id}`,
            };
          } else {
            toolWhy =
              `no ball-nose named in config and none in the tool crib matches the U-round groove width ${fmt(c0.width)} mm — ` +
              `name one in config engraving.ball_dia_mm or record one in the tool crib (tool data is never invented)`;
          }
        }
      } else {
        if (typeof engCfg.endmill_dia_mm === "number") {
          if (engCfg.endmill_dia_mm <= c0.width + 0.01) {
            tool = { kind: "endmill", dia: engCfg.endmill_dia_mm, source: "config" };
          } else {
            toolWhy =
              `groove width ${fmt(c0.width)} mm is narrower than the config endmill dia ${fmt(engCfg.endmill_dia_mm)} mm — ` +
              `name a smaller endmill in config engraving.endmill_dia_mm or record one in the tool crib`;
          }
        } else {
          const cribEm = (opts.toolCrib?.tools ?? [])
            .filter((t) => t.kind === "endmill" && t.dia_mm <= c0.width + 0.01)
            .sort((x, y) => y.dia_mm - x.dia_mm)[0];
          if (cribEm) {
            tool = {
              kind: "endmill", dia: cribEm.dia_mm,
              source: `tool crib ${cribEm.id}`,
            };
          } else {
            toolWhy =
              `no endmill named in config and none in the tool crib fits the U-flat groove width ${fmt(c0.width)} mm — ` +
              `name one in config engraving.endmill_dia_mm or record one in the tool crib (tool data is never invented)`;
          }
        }
      }
      if (!tool) {
        notFlown(toolWhy ?? "no recorded tool matches the groove");
        continue;
      }
      // Radius vs the flown tool disc: each free end is
      // inset by asin(discR/R) against the radial end
      // wall; a radius at/below the disc, or insets that
      // consume the sweep, leaves no flown arc — named,
      // never polyline-approximated or guessed.
      {
        const discR = c0.profile === "u-flat" ? tool.dia / 2 : c0.width / 2;
        const tiny = lst.find((c) => {
          if (!c.arc || Math.abs(c.arc.sweep_deg) >= 360 - 1e-9) return false;
          if (c.arc.radius_mm <= discR) return true;
          const joins = (pt: [number, number]): boolean =>
            lst.some((other) => other !== c &&
              engravingStrokeDistanceMm(
                { points_mm: other.points, length_mm: 0,
                  ...(other.arc ? { arc: other.arc } : {}) },
                pt[0], pt[1]) <= c0.width / 2 + 0.01);
          const freeEnds =
            (joins(c.points[0]!) ? 0 : 1) +
            (joins(c.points[c.points.length - 1]!) ? 0 : 1);
          const insetDeg = Math.asin(
            Math.min(1, discR / c.arc.radius_mm)) * 180 / Math.PI;
          return freeEnds * insetDeg >= Math.abs(c.arc.sweep_deg) - 0.5;
        });
        if (tiny?.arc) {
          notFlown(
            `arc radius ${fmt(tiny.arc.radius_mm)} mm / sweep ${fmt(Math.abs(tiny.arc.sweep_deg))} deg is too small for the tool disc ` +
            `(radius ${fmt(discR)} mm at the face): the free-end insets consume the sweep, leaving no flown arc — ` +
            `remodel with a larger radius/sweep or engrave it by hand`,
          );
          continue;
        }
      }
      const strokes = lst.map((c) => ({
        points_mm: c.points,
        length_mm: r3e(engravingStrokeLengthMm(c.points, c.arc)),
        ...(c.arc ? { arc: c.arc } : {}),
      }));
      const record: EngravingRecord = {
        profile: c0.profile,
        width_mm: c0.width,
        depth_mm: c0.depth,
        face: c0.face,
        ...(c0.included !== undefined ? { included_angle_deg: c0.included } : {}),
        tool_kind: tool.kind,
        tool_dia_mm: r3e(tool.dia),
        ...(tool.angle !== undefined ? { tool_angle_deg: tool.angle } : {}),
        tool_source: tool.source,
        strokes,
      };
      const baseName =
        `ENGRAVING_${c0.face === "bottom" ? "SIDE_B_" : ""}` +
        `${c0.profile === "v" ? "V" : c0.profile === "u-flat" ? "UFLAT" : "UROUND"}` +
        `_W${fmt(c0.width)}_D${fmt(c0.depth)}`;
      const layerName = engravingDetections.some((d) => d.layerName === baseName)
        ? `${baseName}_${++layerSeq}`
        : baseName;
      const faces = [...new Set(lst.flatMap((c) => c.faces))];
      const pocketsHit = lst.flatMap((c) => (c.pocket ? [c.pocket] : []));
      const bottomHit = [...new Set(
        lst.flatMap((c) => (c.bottomFeature ? [c.bottomFeature] : [])))];
      for (const f of faces) engravingFaces.add(f);
      for (const p of pocketsHit) {
        p.suppressed = true;
        // The arc end-cap suppression flag is consumed
        // with the pocket artifact when the groove flies.
        const supPrefix =
          `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)}`;
        for (let i = flags.length - 1; i >= 0; i--) {
          if (flags[i]!.startsWith(supPrefix)) flags.splice(i, 1);
        }
      }
      // Bottom U-flat census artifact consumed with the
      // groove (v428bottomengraving): the census pocket
      // and its POCKET NOT FROM TOP flag leave with the
      // ENGRAVING_SIDE_B layer — never double-flown as
      // a side-B pocket, and the groove alone does not
      // originate a flip setup.
      for (const bf of bottomHit) {
        const idx = bottomFeatures.indexOf(bf);
        if (idx >= 0) bottomFeatures.splice(idx, 1);
        const censusPrefix =
          `POCKET NOT FROM TOP (second-side pocket, cavity opens downward): ` +
          `footprint (${fmt(bf.footprint_mm[0])},${fmt(bf.footprint_mm[1])})..` +
          `(${fmt(bf.footprint_mm[2])},${fmt(bf.footprint_mm[3])})`;
        for (let i = flags.length - 1; i >= 0; i--) {
          if (flags[i]!.startsWith(censusPrefix)) flags.splice(i, 1);
        }
      }
      engravingDetections.push({
        layerName, record, faces, pockets: pocketsHit, bottomFeatures: bottomHit,
      });
      flags.push(
        `engraving_detected: ${measured} — flown along the measured centreline(s) at depth ${fmt(c0.depth)} mm ` +
        `with ${tool.source} ${tool.kind}${tool.angle !== undefined ? ` ${tool.angle} deg` : ""} dia ${fmt(tool.dia)} mm ` +
        (c0.face === "bottom"
          ? `(config engraving) side-B only in a ready flip setup with flown side-B work ` +
            `(after side-B pocket/drill, before side-B profile; bottom engraving does not ` +
            `originate a flip alone), mirrored through the flip datum; ` +
            `through-cut/pocket/post/census artifacts consumed`
          : `(config engraving) before profile; through-cut/pocket/post artifacts consumed`),
      );
    }
  }

  // ---- modeled edge chamfer (v428chamferdetect): opt-in
  // only (config chamfer.fly=true; default off leaves every
  // flag/layer byte-identical). A straight top-edge chamfer
  // is a ring of slanted PLANAR faces sharing one height
  // and one angle, meeting the top face along its outer
  // wire (the contour source) and the vertical wall one
  // width below/outside it. Measured width =
  // height*tan(angle from vertical), cross-checked by
  // expanding the top contour by the width onto the wall
  // footprint (the solid bbox) and by chamfer face area
  // coverage of the contour perimeter. On detection the
  // profile is corrected to the wall outline — today the
  // silhouette is the top outline and the part would be
  // cut one chamfer width small per side — whether or not
  // the chamfer flies. It flies only with a V-bit named in
  // config or recorded in the tool crib whose included
  // angle matches within tolerance and whose radius
  // reaches (height + tip margin)*tan(half-angle);
  // otherwise chamfer_not_flown names the missing
  // tool/angle/reach and the post-processing entry stands.
  // Fillet / full-height taper / non-uniform chamfer are
  // named, never guessed. A bottom-edge chamfer measures
  // identically (contour = bottom face outer wire) and
  // emits a CHAMFER_SIDE_B layer (v428chamfersideb): plan
  // synthesis flies it only in a ready flip setup whose
  // sheet already carries flown side-B work, else strips
  // it and names chamfer_not_flown with the remedy.
  interface ChamferDetection {
    edge: "top" | "bottom";
    segs: ClassSeg[];
    poly: Pt[];
    widthMm: number;
    heightMm: number;
    faceAngleDeg: number;
    includedDeg: number;
    tipMarginMm: number;
    toolAngleDeg: number;
    toolDiaMm: number;
    toolSource: string;
    layerName: string;
    // Circular ring only (v428circularchamfer): outer =
    // disc/boss top ring (contour inside the wall),
    // pocket = circular pocket rim (contour outside the
    // pocket wall); absent on a straight edge chamfer.
    ring?: "outer" | "pocket";
    cx?: number;
    cy?: number;
    contourRadiusMm?: number;
    wallRadiusMm?: number;
    // Partial span only (v428partialarcchamfer): the
    // measured chamfered portion of the edge; the layer
    // contour stays the full top contour and the
    // generator flies exactly this span.
    partial?: PartialChamferSpan;
  }
  const chamferDetections: ChamferDetection[] = [];
  const chamferFaces = new Set<FaceRec>();
  // Cone faces the circular-ring census claimed (flown,
  // not-flown, ambiguous, countersink-owned): the
  // countersink path never re-names or double-flies one.
  const circularClaimedFaces = new Set<FaceRec>();
  if (opts.chamferFly?.fly) {
    const flyCfg = opts.chamferFly;
    const angleTol = flyCfg.angle_tolerance_deg ?? 2;
    const slanted = nonprismInfo.filter(
      (i) => i.kind === "chamfer" && !engravingFaces.has(i.face),
    );
    const topSlanted = slanted.filter(
      (i) =>
        Math.abs(i.face.bbox.zmax - zmax) <= 0.06 &&
        i.face.bbox.zmin > zmin + 0.05,
    );
    const bottomSlanted = slanted.filter(
      (i) =>
        Math.abs(i.face.bbox.zmin - zmin) <= 0.06 &&
        i.face.bbox.zmax < zmax - 0.05,
    );
    const fullSlanted = slanted.filter(
      (i) =>
        Math.abs(i.face.bbox.zmax - zmax) <= 0.06 &&
        Math.abs(i.face.bbox.zmin - zmin) <= 0.06,
    );
    const ambiguous = (why: string): void => {
      flags.push(
        `chamfer_ambiguous: ${why}; no chamfer layer proposed (named, not guessed; opt out with config chamfer.fly=false)`,
      );
    };
    // Partial straight span (v428partialarcchamfer): one
    // slanted planar face whose edge-face contour segment
    // is only part of the contour — the chamfer stops at
    // a step/corner and the remainder is a true sharp
    // edge. Measured from the face wire (span endpoints,
    // outward normal from the face normal), cross-checked
    // like measureEdge (width = height*tan(angle), face
    // area over the span, centre offset, wall outline =
    // contour with only the span segment expanded by the
    // width, sharp span unchanged). Top spans fly opt-in
    // with a matching recorded V-bit; bottom spans emit
    // a SIDE_B layer plan synthesis flies only in a
    // ready flip setup (v428bottompartialchamfer), else
    // strips + names chamfer_not_flown with the remedy;
    // a span too short for tool entry, or one that does
    // not measure cleanly, is ambiguous by name — never
    // extended, never guessed. Returns true when it
    // dispositioned the edge (flag pushed either way).
    const measurePartialStraight = (
      edge: "top" | "bottom",
      edgeSlanted: typeof slanted,
      edgeSegs: ClassSeg[],
      edgePoly: Pt[],
      height: number,
      width: number,
      faceAngle: number,
    ): boolean => {
      if (edgeSlanted.length !== 1) return false;
      const info = edgeSlanted[0]!;
      const nxy = Math.hypot(info.face.normal.x, info.face.normal.y);
      if (!(nxy > 0.1)) return false;
      const normal: Pt = {
        x: info.face.normal.x / nxy,
        y: info.face.normal.y / nxy,
      };
      // The span segment: the face-wire line segment
      // farthest inward (against the outward normal) —
      // the segment the chamfer shares with the edge face.
      const faceSegs = wireSegments(kernel, info.face.outer)
        .filter((sg): sg is Extract<ClassSeg, { kind: "line" }> => sg.kind === "line");
      if (faceSegs.length < 3) return false;
      let spanSeg = faceSegs[0]!;
      let spanDot = Infinity;
      for (const sg of faceSegs) {
        const mx = (sg.p1.x + sg.p2.x) / 2;
        const my = (sg.p1.y + sg.p2.y) / 2;
        const d = mx * normal.x + my * normal.y;
        if (d < spanDot) {
          spanDot = d;
          spanSeg = sg;
        }
      }
      const spanLen = Math.hypot(spanSeg.p2.x - spanSeg.p1.x, spanSeg.p2.y - spanSeg.p1.y);
      const included = 2 * faceAngle;
      const tipMargin = Math.min(0.25, (thickness - height) / 2);
      const measured =
        `partial ${edge}-edge chamfer span (${fmt(spanSeg.p1.x)},${fmt(spanSeg.p1.y)})-` +
        `(${fmt(spanSeg.p2.x)},${fmt(spanSeg.p2.y)}), length ${fmt(spanLen)} mm, ` +
        `${fmt(width)} mm wide x ${fmt(height)} mm tall, face ` +
        `${pyFormatFixed(faceAngle, 1)} deg from vertical, included angle ` +
        `${pyFormatFixed(included, 1)} deg`;
      const minSpan = partialMinSpanMm({
        widthMm: width, heightMm: height, tipMarginMm: tipMargin,
        angleDeg: included,
      });
      if (spanLen < minSpan) {
        ambiguous(
          `${measured} — span too short for V-bit entry/exit ` +
            `(feather zones need ${fmt(minSpan)} mm); the partial chamfer stays in the post-processing plan`,
        );
        return true;
      }
      // The span must be a segment of the edge contour.
      const nearPt = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) <= 0.15;
      const contourIdx = edgeSegs.findIndex(
        (sg) =>
          sg.kind === "line" &&
          ((nearPt(sg.p1, spanSeg.p1) && nearPt(sg.p2, spanSeg.p2)) ||
            (nearPt(sg.p1, spanSeg.p2) && nearPt(sg.p2, spanSeg.p1))),
      );
      if (contourIdx < 0) {
        ambiguous(
          `${measured} — the span segment is not part of the ${edge} contour, ` +
            `so its terminations cannot be measured cleanly`,
        );
        return true;
      }
      const contourSeg = edgeSegs[contourIdx] as Extract<ClassSeg, { kind: "line" }>;
      const e1 = contourSeg.p1;
      const e2 = contourSeg.p2;
      // Face-area coverage over the span + centre offset.
      const slant = Math.hypot(width, height);
      const expectArea = spanLen * slant;
      if (info.face.area < 0.7 * expectArea || info.face.area > 1.45 * expectArea) {
        ambiguous(
          `${measured} — chamfer face area ${pyFormatFixed(info.face.area, 0)} mm2 does not cover ` +
            `the span (length x slant ${pyFormatFixed(expectArea, 0)} mm2)`,
        );
        return true;
      }
      const ux = (e2.x - e1.x) / spanLen;
      const uy = (e2.y - e1.y) / spanLen;
      const ct = Math.max(0, Math.min(spanLen,
        (info.face.center.x - e1.x) * ux + (info.face.center.y - e1.y) * uy));
      const centreOff = Math.hypot(
        info.face.center.x - (e1.x + ux * ct),
        info.face.center.y - (e1.y + uy * ct),
      );
      if (Math.abs(centreOff - width / 2) > Math.max(0.35, 0.3 * width)) {
        ambiguous(
          `${measured} — the slanted face centre does not sit half a chamfer width outside the span`,
        );
        return true;
      }
      // Termination kind per endpoint from the adjacent
      // contour segment: a short segment back to the sharp
      // edge is a step; a long outer edge is a corner.
      const termKind = (sg: ClassSeg | undefined): string => {
        if (!sg) return "step";
        if (sg.kind === "arc" || sg.kind === "circle") return "arc";
        if (sg.kind === "poly") return "blend";
        const len = Math.hypot(sg.p2.x - sg.p1.x, sg.p2.y - sg.p1.y);
        return len <= width + 0.3 ? "step" : "corner";
      };
      const nSegs = edgeSegs.length;
      const termination: [string, string] = [
        termKind(edgeSegs[(contourIdx - 1 + nSegs) % nSegs]),
        termKind(edgeSegs[(contourIdx + 1) % nSegs]),
      ];
      if (termination.includes("blend")) {
        ambiguous(
          `${measured} — the span terminates in a blend/spline contour segment, not a clean step or corner`,
        );
        return true;
      }
      // Wall outline: contour with only the span segment
      // expanded by the width; sharp span unchanged.
      const movePt = (q: Pt): Pt =>
        nearPt(q, e1) || nearPt(q, e2)
          ? { x: q.x + normal.x * width, y: q.y + normal.y * width }
          : q;
      const wallSegs: ClassSeg[] = [];
      for (const sg of edgeSegs) {
        if (sg.kind === "line") {
          const p1 = movePt(sg.p1);
          const p2 = movePt(sg.p2);
          if (Math.hypot(p2.x - p1.x, p2.y - p1.y) < 1e-6) continue;
          wallSegs.push({ kind: "line", p1, p2 });
        } else {
          wallSegs.push(sg);
        }
      }
      const wb = segsBbox(wallSegs);
      const bbArr = [bb.xmin, bb.ymin, bb.xmax, bb.ymax];
      const wallErr = Math.max(...wb.map((v, i) => Math.abs(v - bbArr[i]!)));
      // The wall outline must not escape the solid; a
      // boss-top span's wall sits inside the plate bbox.
      const escapes = wb[0] < bbArr[0]! - 0.15 || wb[1] < bbArr[1]! - 0.15 ||
        wb[2] > bbArr[2]! + 0.15 || wb[3] > bbArr[3]! + 0.15;
      if (escapes) {
        ambiguous(
          `${measured} — the span expanded by the chamfer width escapes the wall footprint by ${fmt(wallErr)} mm`,
        );
        return true;
      }
      const partial: PartialChamferSpan = {
        kind: "straight",
        span_length_mm: pyRound(spanLen, 3),
        endpoints_mm: [
          [pyRound(e1.x, 3) + 0, pyRound(e1.y, 3) + 0],
          [pyRound(e2.x, 3) + 0, pyRound(e2.y, 3) + 0],
        ],
        normal_mm: [pyRound(normal.x, 6) + 0, pyRound(normal.y, 6) + 0],
        termination,
      };
      const termText = `termination ${termination[0]}/${termination[1]}, sharp remainder uncut by the chamfer op`;
      // Profile at the wall outline over the chamfered
      // span only when the profile is this outline (a
      // boss-top span leaves the plate profile standing).
      const profBb = profilePoly.length
        ? [
            Math.min(...profilePoly.map((q) => q.x)),
            Math.min(...profilePoly.map((q) => q.y)),
            Math.max(...profilePoly.map((q) => q.x)),
            Math.max(...profilePoly.map((q) => q.y)),
          ]
        : null;
      const profileIsWall = profBb !== null &&
        wb.every((v, i) => Math.abs(v - profBb[i]!) <= 0.6);
      if (profileIsWall) {
        const r3p = (q: Pt): Pt => ({ x: pyRound(q.x, 3) + 0, y: pyRound(q.y, 3) + 0 });
        profileSegs = wallSegs.map((sg) =>
          sg.kind === "line"
            ? { kind: "line" as const, p1: r3p(sg.p1), p2: r3p(sg.p2) }
            : sg,
        );
        profilePoly = wallSegs.flatMap((sg) =>
          sg.kind === "line"
            ? [r3p(sg.p1)]
            : sg.kind === "arc"
              ? Array.from({ length: 32 }, (_, i) => {
                  // ClassSeg arc angles are degrees.
                  const a = (sg.a0 + (pyMod(sg.a1 - sg.a0, 360) * i) / 32) * (Math.PI / 180);
                  return r3p({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
                })
              : [],
        );
        profileSource =
          `wall outline (${edge} contour with the partial chamfer span expanded by ${fmt(width)} mm, sharp span unchanged)`;
        for (let i = flags.length - 1; i >= 0; i--) {
          if (
            flags[i]!.startsWith("SILHOUETTE UNION HAS") ||
            flags[i]!.startsWith("PROFILE OUTLINE DIFFERS") ||
            flags[i]!.startsWith("VERTICAL WALLS EXTEND")
          ) {
            flags.splice(i, 1);
          }
        }
      }
      const { tool, notFlown } = selectVBit({
        cfg: flyCfg,
        included,
        needRadius: (angle) =>
          (height + tipMargin) * Math.tan(((angle / 2) * Math.PI) / 180),
        feature: "partial chamfer",
        configKey: "chamfer",
        reachPhrase: (angle) =>
          `height ${fmt(height)} mm + tip margin ${fmt(tipMargin)} mm at ` +
          `${pyFormatFixed(angle, 1)} deg needs radius ` +
          `${fmt((height + tipMargin) * Math.tan(((angle / 2) * Math.PI) / 180))} mm`,
      });
      if (tool === null) {
        flags.push(
          `chamfer_not_flown: ${measured}, ${termText} — NOT FLOWN: ${notFlown}; ` +
            `the chamfer stays in the post-processing plan`,
        );
        return true;
      }
      const layerName = edge === "bottom"
        ? `CHAMFER_PARTIAL_SIDE_B_W${fmt(width)}_H${fmt(height)}`
        : `CHAMFER_PARTIAL_W${fmt(width)}_H${fmt(height)}`;
      chamferDetections.push({
        edge,
        segs: edgeSegs,
        poly: edgePoly,
        widthMm: width,
        heightMm: height,
        faceAngleDeg: faceAngle,
        includedDeg: included,
        tipMarginMm: tipMargin,
        toolAngleDeg: tool.angle,
        toolDiaMm: tool.dia,
        toolSource: tool.source,
        layerName,
        partial,
      });
      chamferFaces.add(info.face);
      flags.push(
        `chamfer_detected: ${measured}, ${termText} — ${layerName} layer proposed with ` +
          `${pyFormatFixed(tool.angle, 1)} deg V-bit dia ${fmt(tool.dia)} mm from ${tool.source}, ` +
          `axis over exactly the measured span with feathered entry/exit at the terminations, ` +
          `profile at the wall outline over the span and sharp elsewhere` +
          (edge === "bottom"
            ? `, to fly in the side-B setup before the side-B profile ` +
              `(without a ready flip setup it is named not flown at plan)`
            : "") +
          ` (opt out with config chamfer.fly=false)`,
      );
      return true;
    };
    // One edge's measurement (v428chamfersideb decomposed
    // the top rule): top and bottom share every check —
    // uniform height/angle, contour = the edge face's outer
    // wire, wall = contour expanded by the width validated
    // against the solid bbox, face-area coverage, centre
    // offset — so there is no second chamfer rule to drift.
    const measureEdge = (
      edge: "top" | "bottom",
      edgeSlanted: typeof slanted,
      edgeFaces: FaceRec[],
    ): void => {
      const heights = edgeSlanted.map((i) => i.face.bbox.zmax - i.face.bbox.zmin);
      const height = heights.reduce((a, b) => a + b, 0) / heights.length;
      // angleDeg is acos(|nz|): 0 = flat, 90 = vertical.
      // The face angle from vertical is its complement.
      const faceAngles = edgeSlanted.map((i) => 90 - (i.angleDeg ?? 90));
      const faceAngle =
        faceAngles.reduce((a, b) => a + b, 0) / faceAngles.length;
      const width = height * Math.tan((faceAngle * Math.PI) / 180);
      let why: string | null = null;
      if (Math.max(...heights) - Math.min(...heights) > 0.1) {
        why = `non-uniform chamfer heights ${heights.map((h) => fmt(h)).join("/")} mm on the ${edge} edge`;
      } else if (Math.max(...faceAngles) - Math.min(...faceAngles) > 1.5) {
        const named = [...new Set(faceAngles.map((a) => pyFormatFixed(a, 1)))].join("/");
        why = `non-uniform chamfer face angles ${named} deg from vertical on the ${edge} edge`;
      } else if (!(height >= 0.2) || !(width >= 0.2)) {
        why = `${edge}-edge chamfer ${fmt(width)} mm wide x ${fmt(height)} mm tall is below the measurable 0.20 mm floor`;
      } else if (faceAngle < 5 || faceAngle > 85) {
        why = `${edge}-edge slanted face angle ${pyFormatFixed(faceAngle, 1)} deg from vertical is a ledge/draft, not a chamfer a V-bit flies`;
      } else if (edgeFaces.length !== 1) {
        why = `${edge} face is ${edgeFaces.length} faces, so the chamfer ${edge} contour is not one outer wire`;
      }
      let edgeSegs: ClassSeg[] = [];
      let edgePoly: Pt[] = [];
      let wall: { segs: ClassSeg[]; poly: Pt[] } | null = null;
      // Full-ring failure modes a partial span can still
      // measure (v428partialarcchamfer); non-uniform /
      // ledge / floor failures never reach the partial
      // path — they stay ambiguous by name.
      let partialEligible = false;
      if (why === null) {
        edgeSegs = wireSegments(kernel, edgeFaces[0]!.outer);
        edgePoly = wireSamplePoints(kernel, edgeFaces[0]!.outer);
        if (!edgeSegs.length || edgePoly.length < 3) {
          why = `${edge} face outer wire does not sample to a contour`;
        } else if (edgeSegs.some((sg) => sg.kind === "poly")) {
          why = `${edge} contour carries spline/poly segments the chamfer offset cannot fly`;
        } else {
          wall = expandPocketOutline(edgeSegs, edgePoly, width);
          if (wall === null) {
            partialEligible = true;
            why = `${edge} contour expanded by the chamfer width ${fmt(width)} mm does not form a wall outline`;
          } else {
            const wb = segsBbox(wall.segs);
            const bbArr = [bb.xmin, bb.ymin, bb.xmax, bb.ymax];
            const err = Math.max(...wb.map((v, i) => Math.abs(v - bbArr[i]!)));
            if (err > 0.15) {
              partialEligible = true;
              why =
                `${edge} contour expanded by the chamfer width ${fmt(width)} mm misses the wall footprint ` +
                `by ${fmt(err)} mm (partial-edge chamfer or another feature moves the outline)`;
            }
          }
        }
      }
      if (why === null) {
        // Coverage: the chamfer faces must ring the contour.
        // Face area vs contour perimeter x slant height
        // (corner diagonals add a few percent); a partial
        // chamfer reads far below.
        const slant = Math.hypot(width, height);
        const expectArea = segsPerimeter(edgeSegs) * slant;
        const faceArea = edgeSlanted.reduce((a, i) => a + i.face.area, 0);
        if (!(expectArea > 0) || faceArea < 0.75 * expectArea || faceArea > 1.35 * expectArea) {
          partialEligible = true;
          why =
            `chamfer face area ${pyFormatFixed(faceArea, 0)} mm2 does not ring the ${edge} contour ` +
            `(perimeter x slant ${pyFormatFixed(expectArea, 0)} mm2) — partial-edge chamfer`;
        } else {
          // Each face centre sits about half a width outside
          // the edge contour.
          const off = edgeSlanted.some(
            (i) =>
              Math.abs(distToPolyBoundary(i.face.center.x, i.face.center.y, edgePoly) - width / 2) >
              Math.max(0.35, 0.3 * width),
          );
          if (off) {
            why = `a slanted ${edge} face centre does not sit half a chamfer width outside the ${edge} contour`;
          }
        }
      }
      if (why !== null || wall === null) {
        if (
          partialEligible &&
          measurePartialStraight(edge, edgeSlanted, edgeSegs, edgePoly, height, width, faceAngle)
        ) {
          return;
        }
        ambiguous(why ?? `${edge}-edge chamfer contour is not measurable`);
        return;
      }
      const included = 2 * faceAngle;
      const tipMargin = Math.min(0.25, (thickness - height) / 2);
      // Correct the profile to the wall outline either
      // way; the stale silhouette flags are replaced by
      // the chamfer flag below.
      // Round the expanded outline to the 3 dp record
      // precision (expansion float dust: 60.00000000000001).
      const r3p = (q: Pt): Pt => ({ x: pyRound(q.x, 3) + 0, y: pyRound(q.y, 3) + 0 });
      profileSegs = wall.segs.map((sg) =>
        sg.kind === "line"
          ? { kind: "line" as const, p1: r3p(sg.p1), p2: r3p(sg.p2) }
          : sg.kind === "arc"
            ? { ...sg, c: r3p(sg.c), r: pyRound(sg.r, 3) }
            : sg.kind === "circle"
              ? { ...sg, c: r3p(sg.c), r: pyRound(sg.r, 3) }
              : sg,
      );
      profilePoly = wall.poly.map(r3p);
      profileSource =
        `wall outline (${edge} face outer wire expanded by chamfer width ${fmt(width)} mm)`;
      for (let i = flags.length - 1; i >= 0; i--) {
        if (
          flags[i]!.startsWith("SILHOUETTE UNION HAS") ||
          flags[i]!.startsWith("PROFILE OUTLINE DIFFERS") ||
          flags[i]!.startsWith("VERTICAL WALLS EXTEND")
        ) {
          flags.splice(i, 1);
        }
      }
      const measured =
        `${edge}-edge chamfer ${fmt(width)} mm wide x ${fmt(height)} mm tall, ` +
        `face ${pyFormatFixed(faceAngle, 1)} deg from vertical, included angle ` +
        `${pyFormatFixed(included, 1)} deg, contour from the ${edge} face outer wire, ` +
        `profile corrected to the wall outline`;
      const { tool, notFlown } = selectVBit({
        cfg: flyCfg,
        included,
        needRadius: (angle) =>
          (height + tipMargin) * Math.tan(((angle / 2) * Math.PI) / 180),
        feature: "chamfer",
        configKey: "chamfer",
        reachPhrase: (angle) =>
          `height ${fmt(height)} mm + tip margin ${fmt(tipMargin)} mm at ` +
          `${pyFormatFixed(angle, 1)} deg needs radius ` +
          `${fmt((height + tipMargin) * Math.tan(((angle / 2) * Math.PI) / 180))} mm`,
      });
      if (tool === null) {
        flags.push(
          `chamfer_not_flown: ${measured} — NOT FLOWN: ${notFlown}; ` +
            `the chamfer stays in the post-processing plan`,
        );
        return;
      }
      const layerName = edge === "bottom"
        ? `CHAMFER_SIDE_B_W${fmt(width)}_H${fmt(height)}`
        : `CHAMFER_W${fmt(width)}_H${fmt(height)}`;
      chamferDetections.push({
        edge,
        segs: edgeSegs,
        poly: edgePoly,
        widthMm: width,
        heightMm: height,
        faceAngleDeg: faceAngle,
        includedDeg: included,
        tipMarginMm: tipMargin,
        toolAngleDeg: tool.angle,
        toolDiaMm: tool.dia,
        toolSource: tool.source,
        layerName,
      });
      for (const i of edgeSlanted) chamferFaces.add(i.face);
      flags.push(
        `chamfer_detected: ${measured} — ${layerName} layer proposed with ` +
          `${pyFormatFixed(tool.angle, 1)} deg V-bit dia ${fmt(tool.dia)} mm from ${tool.source}` +
          (edge === "bottom"
            ? `, to fly in the side-B setup before the side-B profile ` +
              `(without a ready flip setup it is named not flown at plan)`
            : "") +
          ` (opt out with config chamfer.fly=false)`,
      );
    };
    if (topSlanted.length) measureEdge("top", topSlanted, topFaces);
    if (bottomSlanted.length) measureEdge("bottom", bottomSlanted, bottomFaces);
    if (!topSlanted.length && !bottomSlanted.length) {
      if (fullSlanted.length) {
        const a = 90 - (fullSlanted[0]!.angleDeg ?? 90);
        ambiguous(
          `outer wall is a full-height taper (${pyFormatFixed(a, 1)} deg from vertical over ` +
            `${fmt(thickness)} mm, no vertical wall band) — a tapered/draft wall, not an edge chamfer`,
        );
      } else {
        // A top outer-edge fillet/roundover: fillet faces
        // reaching the top face and touching the solid bbox.
        const topFillet = nonprismInfo.filter((i) => {
          if (i.kind !== "fillet") return false;
          const f = i.face;
          if (Math.abs(f.bbox.zmax - zmax) > 0.06) return false;
          if (f.bbox.zmin <= zmin + 0.05) return false;
          return (
            Math.abs(f.bbox.xmin - bb.xmin) < 0.06 ||
            Math.abs(f.bbox.xmax - bb.xmax) < 0.06 ||
            Math.abs(f.bbox.ymin - bb.ymin) < 0.06 ||
            Math.abs(f.bbox.ymax - bb.ymax) < 0.06
          );
        });
        if (topFillet.length) {
          const r = topFillet[0]!.radius;
          ambiguous(
            `top outer edge is a fillet/roundover${typeof r === "number" ? ` R${fmt(r)} mm` : ""}, ` +
              `not a straight chamfer — a V-bit cannot fly a roundover`,
          );
        }
      }
    }

    // ---- circular ring chamfer (v428circularchamfer top,
    // v428bottomedgesideb bottom): a vertical cone face
    // is a chamfer ring when a coaxial vertical cylinder
    // wall band stands beside it (below a top cone,
    // above a bottom cone). Wall at the wide radius =
    // outer disc/boss ring (contour = edge-face circle,
    // wall radius outside it); wall at the narrow radius
    // = circular pocket rim (contour = edge opening,
    // wall = pocket wall). A coaxial hole meeting the
    // narrow dia is a countersink — owned by
    // v428countersinkfly, never double-flown here. No
    // wall band (full-height taper), clipped/partial
    // arc, internal cone: named, never guessed. A bottom
    // ring emits a SIDE_B layer flown only in a ready
    // flip setup. Same selectVBit rule and tip-margin
    // form as the straight chamfer; the generator
    // offsets the axis outward (outer) / inward
    // (pocket) from the contour.
    const cylGroups = new Map<string, { cx: number; cy: number; r: number; z0: number; z1: number; span: number }>();
    for (const c of cylZ) {
      const key = `${pyRound(c.cx, 2)},${pyRound(c.cy, 2)},${pyRound(c.r, 3)},${pyRound(c.z0, 3)},${pyRound(c.z1, 3)}`;
      const g = cylGroups.get(key) ?? { cx: c.cx, cy: c.cy, r: c.r, z0: c.z0, z1: c.z1, span: 0 };
      g.span += c.span;
      cylGroups.set(key, g);
    }
    const wallBelow = (cx: number, cy: number, r: number, zTopWall: number) =>
      [...cylGroups.values()].some(
        (g) =>
          Math.abs(g.cx - cx) < 0.05 && Math.abs(g.cy - cy) < 0.05 &&
          Math.abs(g.r - r) <= 0.15 && Math.abs(g.z1 - zTopWall) <= 0.06 &&
          g.z0 < zTopWall - 0.05 && g.span >= 5.5,
      );
    const wallAbove = (cx: number, cy: number, r: number, zBotWall: number) =>
      [...cylGroups.values()].some(
        (g) =>
          Math.abs(g.cx - cx) < 0.05 && Math.abs(g.cy - cy) < 0.05 &&
          Math.abs(g.r - r) <= 0.15 && Math.abs(g.z0 - zBotWall) <= 0.06 &&
          g.z1 > zBotWall + 0.05 && g.span >= 5.5,
      );
    for (const info of nonprismInfo) {
      if (info.kind !== "taper") continue;
      const cx = info.cx ?? info.face.center.x;
      const cy = info.cy ?? info.face.center.y;
      const z0 = info.z0 ?? info.face.bbox.zmin;
      const z1 = info.z1 ?? info.face.bbox.zmax;
      const semi = Math.abs(info.semiAngleDeg ?? 0);
      const height = z1 - z0;
      const width = height * Math.tan((semi * Math.PI) / 180);
      const fb = info.face.bbox;
      const bw = fb.xmax - fb.xmin;
      const bh = fb.ymax - fb.ymin;
      const wideR = Math.max(bw, bh) / 2;
      const narrowR = wideR - width;
      const atTop = Math.abs(z1 - zmax) <= 0.06;
      const atBottom = Math.abs(z0 - zmin) <= 0.06;
      const claim = () => circularClaimedFaces.add(info.face);
      if (!info.axis || Math.abs(Math.abs(info.axis[2]!) - 1.0) > 1e-3) {
        claim();
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) Z ${fmt(z0)}..${fmt(z1)} has a non-vertical axis — not a circular chamfer ring a top-setup V-bit flies`,
        );
        continue;
      }
      const clipped =
        Math.abs(bw - bh) > 0.1 ||
        Math.abs((fb.xmin + fb.xmax) / 2 - cx) > 0.1 ||
        Math.abs((fb.ymin + fb.ymax) / 2 - cy) > 0.1;
      if (clipped) {
        // Partial arc span (v428partialarcchamfer top outer,
        // v428bottompartialchamfer bottom outer,
        // v428pocketrimpartialarc top pocket-rim,
        // v428bottompocketrimpartialarc bottom pocket-rim):
        // a clipped cone whose arc endpoints, sweep, and
        // coaxial partial wall band measure cleanly flies
        // over exactly the measured arc — bottom spans as
        // SIDE_B layers in a ready flip setup, pocket-rim
        // axis inward from the opening; countersink-owned /
        // ledge / short partial arcs are named, never
        // guessed.
        claim();
        const clippedWhy =
          `circular chamfer cone at (${fmt(cx)},${fmt(cy)}) wide R${fmt(wideR)} height ${fmt(height)} mm is a clipped/partial arc ` +
          `(face bbox ${fmt(bw)}x${fmt(bh)} mm, not a full ring)`;
        if (semi < 5 || semi > 85) {
          ambiguous(
            `${clippedWhy} — semi-angle ${pyFormatFixed(semi, 1)} deg is a ledge/draft termination, not a chamfer a V-bit flies`,
          );
          continue;
        }
        if (!(height >= 0.2) || !(width >= 0.2)) {
          ambiguous(
            `${clippedWhy} — width ${fmt(width)} mm x height ${fmt(height)} mm is below the measurable 0.20 mm floor`,
          );
          continue;
        }
        const arcEdge: "top" | "bottom" =
          atBottom && !atTop ? "bottom" : "top";
        if (atTop && atBottom) {
          ambiguous(
            `${clippedWhy} — it spans the full thickness (no vertical wall band), a tapered/draft wall, not a partial chamfer arc`,
          );
          continue;
        }
        if (!atTop && !atBottom) {
          ambiguous(
            `${clippedWhy} — it opens on neither the top nor the bottom face (pocket-floor/internal cone), not flown from either setup`,
          );
          continue;
        }
        // Radii + sweep from the cone face wire arcs.
        const faceSegs = wireSegments(kernel, info.face.outer);
        const arcSegs = faceSegs.filter(
          (sg): sg is Extract<ClassSeg, { kind: "arc" }> =>
            sg.kind === "arc" &&
            Math.abs(sg.c.x - cx) <= 0.15 && Math.abs(sg.c.y - cy) <= 0.15,
        );
        const radii = arcSegs.map((sg) => sg.r).sort((a, b) => a - b);
        const rMin = radii[0] ?? NaN;
        const rMax = radii[radii.length - 1] ?? NaN;
        if (
          arcSegs.length < 2 || !(rMin > 0.2) ||
          Math.abs(rMax - rMin - width) > 0.15
        ) {
          ambiguous(
            `${clippedWhy} — its face wire does not measure as a two-radius arc span, so the endpoints cannot be terminated cleanly`,
          );
          continue;
        }
        const includedArc = 2 * semi;
        const holeArc = holes.find(
          (h) =>
            Math.abs(h.cx - cx) < 0.05 && Math.abs(h.cy - cy) < 0.05 &&
            Math.abs(h.dia - 2 * rMin) <= 0.3,
        );
        if (holeArc) {
          if (!opts.countersinkFly?.fly) {
            flags.push(
              `chamfer_not_flown: partial ${arcEdge === "bottom" ? "bottom " : ""}cone arc at (${fmt(cx)},${fmt(cy)}) over hole D${fmt(holeArc.dia)} is a partial countersink — ` +
                `countersink-owned, never flown as a partial chamfer arc; enable config countersink.fly or countersink on the drill press`,
            );
          } else {
            circularClaimedFaces.delete(info.face);
          }
          continue;
        }
        // Wall band beside the cone: below a top cone,
        // above a bottom cone (v428bottompartialchamfer).
        const wallSpanBeside = (r: number) =>
          Math.max(0, ...[...cylGroups.values()]
            .filter((g) =>
              Math.abs(g.cx - cx) < 0.05 && Math.abs(g.cy - cy) < 0.05 &&
              Math.abs(g.r - r) <= 0.15 &&
              (arcEdge === "bottom"
                ? Math.abs(g.z0 - z1) <= 0.06 && g.z1 > z1 + 0.05
                : Math.abs(g.z1 - z0) <= 0.06 && g.z0 < z0 - 0.05))
            .map((g) => g.span));
        const outerWallSpan = wallSpanBeside(rMax);
        const innerWallSpan = wallSpanBeside(rMin);
        // Pocket-rim wall band (v428pocketrimpartialarc
        // top, v428bottompocketrimpartialarc bottom): the
        // pocket wall is one trimmed cylinder face whose
        // edge reaches the opening face on the sharp
        // remainder sector, so its band edge is at/past
        // the cone's wall edge, not exactly at it (top:
        // band top at/above cone bottom; bottom: band
        // bottom at/below cone top). Angular coverage
        // under the arc is cross-checked below (cone wall
        // arc sweep + material/air sampling) so another
        // sector's band cannot claim the arc.
        const innerWallSpanRelaxed = Math.max(0, ...[...cylGroups.values()]
          .filter((g) =>
            Math.abs(g.cx - cx) < 0.05 && Math.abs(g.cy - cy) < 0.05 &&
            Math.abs(g.r - rMin) <= 0.15 &&
            (arcEdge === "bottom"
              ? g.z0 <= z1 + 0.06 && g.z1 > z1 + 0.05
              : g.z1 >= z0 - 0.06 && g.z0 < z0 - 0.05))
          .map((g) => g.span));
        const isOuter = outerWallSpan >= 1 && innerWallSpan < 1;
        const isPocket = !isOuter && innerWallSpanRelaxed >= 1 &&
          outerWallSpan < 1;
        if (!isOuter && !isPocket) {
          ambiguous(
            `${clippedWhy} — no single coaxial partial wall band ${arcEdge === "bottom" ? "above" : "below"} it (outer span ${pyFormatFixed(outerWallSpan, 2)} rad, inner span ${pyFormatFixed(Math.max(innerWallSpan, innerWallSpanRelaxed), 2)} rad), a tapered/draft wall, not a partial chamfer arc`,
          );
          continue;
        }
        const ringArc: "outer" | "pocket" = isPocket ? "pocket" : "outer";
        const contourR = isPocket ? rMax : rMin;
        const wallR = isPocket ? rMin : rMax;
        // The kernel may split the cone arc into several
        // wire segments: aggregate the contour-radius
        // pieces (sweep sums, chain endpoints are the
        // span endpoints).
        const contourPieces = arcSegs.filter(
          (sg) => Math.abs(sg.r - contourR) <= 0.05,
        );
        // ClassSeg arc angles are degrees, a0 -> a1 CCW.
        const sweepDegTotal = contourPieces.reduce(
          (a, sg) => a + pyMod(sg.a1 - sg.a0, 360), 0,
        );
        const sweepRad = (sweepDegTotal * Math.PI) / 180;
        const angEq = (a: number, b: number) => {
          let d = Math.abs(pyMod(a - b, 360));
          if (d > 180) d = 360 - d;
          return d <= 0.5;
        };
        const startPiece = contourPieces.find(
          (sg) => !contourPieces.some((o) => o !== sg && angEq(o.a1, sg.a0)),
        ) ?? contourPieces[0]!;
        const endPiece = contourPieces.find(
          (sg) => !contourPieces.some((o) => o !== sg && angEq(o.a0, sg.a1)),
        ) ?? contourPieces[contourPieces.length - 1]!;
        const contourArc = {
          a0: startPiece.a0,
          a1: endPiece.a1,
        };
        const sweepDeg = sweepDegTotal;
        const e1: Pt = {
          x: cx + contourR * Math.cos((contourArc.a0 * Math.PI) / 180),
          y: cy + contourR * Math.sin((contourArc.a0 * Math.PI) / 180),
        };
        const e2: Pt = {
          x: cx + contourR * Math.cos((contourArc.a1 * Math.PI) / 180),
          y: cy + contourR * Math.sin((contourArc.a1 * Math.PI) / 180),
        };
        const spanLen = contourR * sweepRad;
        const hasFlat = faceSegs.some((sg) => sg.kind === "line") ||
          Math.abs(e1.x - e2.x) <= 0.15 || Math.abs(e1.y - e2.y) <= 0.15;
        const termination: [string, string] = hasFlat
          ? ["flat", "flat"]
          : isPocket ? ["step", "step"] : ["arc", "arc"];
        const measuredArc =
          `partial circular ${isPocket ? (arcEdge === "bottom" ? "bottom pocket-rim" : "pocket-rim") : arcEdge === "bottom" ? "bottom outer" : "outer"} chamfer arc at centre (${fmt(cx)},${fmt(cy)}), ` +
          `${isPocket ? "opening" : "contour"} R${fmt(contourR)}, wall R${fmt(wallR)}, width ${fmt(width)} mm x height ${fmt(height)} mm, ` +
          `sweep ${pyFormatFixed(sweepDeg, 1)} deg, span length ${fmt(spanLen)} mm, ` +
          `endpoints (${fmt(e1.x)},${fmt(e1.y)})-(${fmt(e2.x)},${fmt(e2.y)}), ` +
          `termination ${termination[0]}/${termination[1]}, sharp ${isPocket ? "rim " : ""}remainder uncut by the chamfer op, ` +
          `face ${pyFormatFixed(semi, 1)} deg from vertical, included angle ${pyFormatFixed(includedArc, 1)} deg`;
        // Pocket-rim floor/outline (v428pocketrimpartialarc
        // top, v428bottompocketrimpartialarc bottom): the
        // tip flies toward the pocket floor (top) / ceiling
        // (bottom, the censused bottom pocket's floor_z),
        // so it must measure past the cone's wall edge
        // with a wall band between, and the pocket outline
        // must already stand at the wall radius (the sharp
        // rim remainder stands; the outline is never
        // widened to the opening). pocketGapArc is that
        // wall-band gap; pocketBbArc the outline bbox.
        const pocketRecArc = isPocket && arcEdge === "top"
          ? pockets
              .filter(
                (pk) =>
                  !pk.suppressed && pk.z < z0 - 0.05 &&
                  pk.poly.length &&
                  Math.abs((Math.min(...pk.poly.map((q) => q.x)) + Math.max(...pk.poly.map((q) => q.x))) / 2 - cx) < 0.5 &&
                  Math.abs((Math.min(...pk.poly.map((q) => q.y)) + Math.max(...pk.poly.map((q) => q.y))) / 2 - cy) < 0.5,
              )
              .sort((a, b) => b.z - a.z)[0]
          : undefined;
        const bottomPocketArc = isPocket && arcEdge === "bottom"
          ? bottomFeatures
              .filter(
                (bf) =>
                  bf.type === "pocket" && bf.floor_z_mm > z1 + 0.05 &&
                  Math.abs((bf.footprint_mm[0] + bf.footprint_mm[2]) / 2 - cx) < 0.5 &&
                  Math.abs((bf.footprint_mm[1] + bf.footprint_mm[3]) / 2 - cy) < 0.5,
              )
              .sort((a, b) => a.floor_z_mm - b.floor_z_mm)[0]
          : undefined;
        const pocketFloorZArc = arcEdge === "bottom"
          ? bottomPocketArc?.floor_z_mm
          : pocketRecArc?.z;
        const pocketGapArc = pocketFloorZArc === undefined
          ? undefined
          : arcEdge === "bottom"
            ? pocketFloorZArc - z1
            : z0 - pocketFloorZArc;
        const pocketBbArc = arcEdge === "bottom"
          ? bottomPocketArc?.footprint_mm
          : pocketRecArc
            ? [
                Math.min(...pocketRecArc.poly.map((q) => q.x)),
                Math.min(...pocketRecArc.poly.map((q) => q.y)),
                Math.max(...pocketRecArc.poly.map((q) => q.x)),
                Math.max(...pocketRecArc.poly.map((q) => q.y)),
              ]
            : undefined;
        const tipMarginArc = Math.min(
          0.25,
          (thickness - height) / 2,
          pocketGapArc !== undefined
            ? Math.max(0, pocketGapArc / 2)
            : 0.25,
        );
        const minSpanArc = partialMinSpanMm({
          widthMm: width, heightMm: height, tipMarginMm: tipMarginArc,
          angleDeg: includedArc,
        });
        if (spanLen < minSpanArc) {
          ambiguous(
            `${measuredArc} — span too short for V-bit entry/exit (feather zones need ${fmt(minSpanArc)} mm)`,
          );
          continue;
        }
        // Wall band must cover the arc (its sweep is a
        // little smaller: same chord, larger radius).
        if (!isPocket && outerWallSpan < sweepRad - 0.35) {
          ambiguous(
            `${measuredArc} — the partial wall band spans ${pyFormatFixed(outerWallSpan, 2)} rad, less than the cone arc ${pyFormatFixed(sweepRad, 2)} rad, so the span is not terminated cleanly`,
          );
          continue;
        }
        if (isPocket) {
          if (pocketBbArc === undefined || pocketFloorZArc === undefined ||
              pocketGapArc === undefined) {
            ambiguous(
              arcEdge === "bottom"
                ? `${measuredArc} — no bottom pocket ceiling measures above the cone top at (${fmt(cx)},${fmt(cy)}), so the tip margin to the pocket ceiling cannot be verified; chamfer the pocket rim by hand router`
                : `${measuredArc} — no pocket floor measures below the cone bottom at (${fmt(cx)},${fmt(cy)}), so the tip margin to the pocket floor cannot be verified; chamfer the pocket rim by hand router`,
            );
            continue;
          }
          if (pocketGapArc < 0.2) {
            ambiguous(
              arcEdge === "bottom"
                ? `${measuredArc} — pocket ceiling Z ${fmt(pocketFloorZArc)} leaves a ${fmt(pocketGapArc)} mm wall band above the cone top, so the V-bit tip margin would reach the pocket ceiling; deepen the pocket or chamfer the rim by hand router`
                : `${measuredArc} — pocket floor Z ${fmt(pocketFloorZArc)} leaves a ${fmt(pocketGapArc)} mm wall band below the cone bottom, so the V-bit tip margin would reach the pocket floor; deepen the pocket or chamfer the rim by hand router`,
            );
            continue;
          }
          const pkBb = pocketBbArc;
          const wallBb = [cx - wallR, cy - wallR, cx + wallR, cy + wallR];
          if (!pkBb.every((v, i) => Math.abs(v - wallBb[i]!) <= 0.6)) {
            ambiguous(
              `${measuredArc} — the pocket outline bbox [${pkBb.map((v) => fmt(v)).join(",")}] is not the wall circle R${fmt(wallR)} at (${fmt(cx)},${fmt(cy)}), so the pocket outline cannot be corrected to the wall over the span only; chamfer the pocket rim by hand router`,
            );
            continue;
          }
          // Cone wall arc (shared edge with the wall)
          // must cover the opening sweep, and the wall
          // must stand beside the arc angularly: material
          // just outside the wall radius, pocket air just
          // inside it, sampled along the sweep in the wall
          // band past the cone (below a top cone, above a
          // bottom cone).
          const wallArcSweepDeg = arcSegs
            .filter((sg) => Math.abs(sg.r - wallR) <= 0.05)
            .reduce((a, sg) => a + pyMod(sg.a1 - sg.a0, 360), 0);
          const zSample = arcEdge === "bottom"
            ? z1 + Math.min(0.1, pocketGapArc / 2)
            : z0 - Math.min(0.1, pocketGapArc / 2);
          const wallCovers = wallArcSweepDeg >= sweepDeg - 20 &&
            [0.1, 0.3, 0.5, 0.7, 0.9].every((f) => {
              const a = ((contourArc.a0 + sweepDeg * f) * Math.PI) / 180;
              const ca = Math.cos(a);
              const sa = Math.sin(a);
              return kernel.containsPoint(solid,
                  { x: cx + (wallR + 0.1) * ca, y: cy + (wallR + 0.1) * sa, z: zSample },
                  1e-6) &&
                !kernel.containsPoint(solid,
                  { x: cx + (wallR - 0.1) * ca, y: cy + (wallR - 0.1) * sa, z: zSample },
                  1e-6);
            });
          if (!wallCovers) {
            ambiguous(
              `${measuredArc} — the coaxial inner wall band does not cover the arc (cone wall arc sweep ${pyFormatFixed(wallArcSweepDeg, 1)} deg vs opening sweep ${pyFormatFixed(sweepDeg, 1)} deg, or wall/air sampling beside the arc fails), so the span is not terminated cleanly`,
            );
            continue;
          }
          const tanHalfArc = Math.tan(((includedArc / 2) * Math.PI) / 180);
          const axisOffsetArc = tipMarginArc * tanHalfArc +
            Math.max(height * tanHalfArc, width);
          if (contourR - axisOffsetArc < 0.2) {
            ambiguous(
              `${measuredArc} — the inward V-bit axis offset ${fmt(axisOffsetArc)} mm reaches the pocket centre/opposite wall (opening R${fmt(contourR)}), so the groove would gouge the opposite pocket wall; shrink the chamfer or chamfer the rim by hand router`,
            );
            continue;
          }
        }
        const slantArc = Math.hypot(width, height);
        const expectAreaArc = sweepRad * ((contourR + wallR) / 2) * slantArc;
        if (info.face.area < 0.8 * expectAreaArc || info.face.area > 1.2 * expectAreaArc) {
          ambiguous(
            `${measuredArc} — cone face area ${pyFormatFixed(info.face.area, 0)} mm2 does not cover the arc span (expected ${pyFormatFixed(expectAreaArc, 0)} mm2)`,
          );
          continue;
        }
        // Contour loop = contour arc + terminating chord;
        // wall outline = wall arc + its chord. Profile
        // corrected only when the profile is this outline
        // (a boss arc leaves the plate profile standing).
        const contourSegs: ClassSeg[] = [
          { kind: "arc", c: { x: cx, y: cy }, r: contourR, a0: contourArc.a0, a1: contourArc.a1 },
          { kind: "line", p1: e2, p2: e1 },
        ];
        const contourPoly: Pt[] = Array.from({ length: 129 }, (_, i) => {
          const a = (contourArc.a0 + (sweepDeg * i) / 128) * (Math.PI / 180);
          return { x: cx + contourR * Math.cos(a), y: cy + contourR * Math.sin(a) };
        });
        const chordMid: Pt = { x: (e1.x + e2.x) / 2, y: (e1.y + e2.y) / 2 };
        const chordLen = Math.hypot(e2.x - e1.x, e2.y - e1.y);
        const chordDir: Pt = chordLen > 1e-9
          ? { x: (e2.x - e1.x) / chordLen, y: (e2.y - e1.y) / chordLen }
          : { x: 0, y: 1 };
        const chordDist = Math.abs(
          (cx - chordMid.x) * chordDir.y - (cy - chordMid.y) * chordDir.x,
        );
        const halfWall = Math.sqrt(Math.max(0, wallR * wallR - chordDist * chordDist));
        const wallCand: Pt[] = [
          { x: chordMid.x + chordDir.x * halfWall, y: chordMid.y + chordDir.y * halfWall },
          { x: chordMid.x - chordDir.x * halfWall, y: chordMid.y - chordDir.y * halfWall },
        ];
        const wallE1 = Math.hypot(wallCand[0]!.x - e1.x, wallCand[0]!.y - e1.y) <=
            Math.hypot(wallCand[1]!.x - e1.x, wallCand[1]!.y - e1.y)
          ? wallCand[0]!
          : wallCand[1]!;
        const wallE2 = wallE1 === wallCand[0] ? wallCand[1]! : wallCand[0]!;
        const wallA0 = (Math.atan2(wallE1.y - cy, wallE1.x - cx) * 180) / Math.PI;
        const wallA1 = (Math.atan2(wallE2.y - cy, wallE2.x - cx) * 180) / Math.PI;
        const wallSegs: ClassSeg[] = [
          { kind: "arc", c: { x: cx, y: cy }, r: wallR, a0: wallA0, a1: wallA1 },
          { kind: "line", p1: wallE2, p2: wallE1 },
        ];
        const wbArc = segsBbox(wallSegs);
        const profBbArc = profilePoly.length
          ? [
              Math.min(...profilePoly.map((q) => q.x)),
              Math.min(...profilePoly.map((q) => q.y)),
              Math.max(...profilePoly.map((q) => q.x)),
              Math.max(...profilePoly.map((q) => q.y)),
            ]
          : null;
        if (!isPocket && profBbArc && wbArc.every((v, i) => Math.abs(v - profBbArc[i]!) <= 0.6)) {
          const wallSweep = pyMod(wallA1 - wallA0, 360);
          profileSegs = wallSegs;
          profilePoly = Array.from({ length: 129 }, (_, i) => {
            const a = (wallA0 + (wallSweep * i) / 128) * (Math.PI / 180);
            return { x: cx + wallR * Math.cos(a), y: cy + wallR * Math.sin(a) };
          });
          profileSource =
            `wall outline (partial circular ${arcEdge === "bottom" ? "bottom " : ""}chamfer arc wall R${fmt(wallR)} at (${fmt(cx)},${fmt(cy)}))`;
          for (let i = flags.length - 1; i >= 0; i--) {
            if (
              flags[i]!.startsWith("SILHOUETTE UNION HAS") ||
              flags[i]!.startsWith("PROFILE OUTLINE DIFFERS") ||
              flags[i]!.startsWith("VERTICAL WALLS EXTEND")
            ) {
              flags.splice(i, 1);
            }
          }
        }
        const { tool, notFlown } = selectVBit({
          cfg: flyCfg,
          included: includedArc,
          needRadius: (angle) =>
            (height + tipMarginArc) * Math.tan(((angle / 2) * Math.PI) / 180),
          feature: isPocket
            ? `partial circular ${arcEdge === "bottom" ? "bottom " : ""}pocket-rim chamfer arc`
            : "partial circular chamfer arc",
          configKey: "chamfer",
          reachPhrase: (angle) =>
            `height ${fmt(height)} mm + tip margin ${fmt(tipMarginArc)} mm at ` +
            `${pyFormatFixed(angle, 1)} deg needs radius ` +
            `${fmt((height + tipMarginArc) * Math.tan(((angle / 2) * Math.PI) / 180))} mm`,
        });
        if (tool === null) {
          flags.push(
            `chamfer_not_flown: ${measuredArc} — NOT FLOWN: ${notFlown}; ` +
              `the chamfer stays in the post-processing plan`,
          );
          continue;
        }
        let layerName = isPocket
          ? `CHAMFER_PARTIAL_POCKET_RING${arcEdge === "bottom" ? "_SIDE_B" : ""}_R${fmt(contourR)}_W${fmt(width)}_H${fmt(height)}`
          : `CHAMFER_PARTIAL_RING${arcEdge === "bottom" ? "_SIDE_B" : ""}_R${fmt(contourR)}_W${fmt(width)}_H${fmt(height)}`;
        if (chamferDetections.some((d) => d.layerName === layerName)) {
          layerName += `_X${fmt(cx)}_Y${fmt(cy)}`;
        }
        const partial: PartialChamferSpan = {
          kind: "arc",
          span_length_mm: pyRound(spanLen, 3),
          endpoints_mm: [
            [pyRound(e1.x, 3) + 0, pyRound(e1.y, 3) + 0],
            [pyRound(e2.x, 3) + 0, pyRound(e2.y, 3) + 0],
          ],
          termination,
          start_angle_deg: pyRound(((contourArc.a0 % 360) + 360) % 360, 3),
          end_angle_deg: pyRound(((contourArc.a1 % 360) + 360) % 360, 3),
          sweep_deg: pyRound(sweepDeg, 3),
          ccw: true,
        };
        chamferDetections.push({
          edge: arcEdge,
          segs: contourSegs,
          poly: contourPoly,
          widthMm: width,
          heightMm: height,
          faceAngleDeg: semi,
          includedDeg: includedArc,
          tipMarginMm: tipMarginArc,
          toolAngleDeg: tool.angle,
          toolDiaMm: tool.dia,
          toolSource: tool.source,
          layerName,
          ring: ringArc,
          cx,
          cy,
          contourRadiusMm: contourR,
          wallRadiusMm: wallR,
          partial,
        });
        chamferFaces.add(info.face);
        flags.push(
          `chamfer_detected: ${measuredArc} — ${layerName} layer proposed with ` +
            `${pyFormatFixed(tool.angle, 1)} deg V-bit dia ${fmt(tool.dia)} mm from ${tool.source}, ` +
            (isPocket
              ? `axis inward from the opening over exactly the measured arc with feathered entry/exit at the terminations, ` +
                (arcEdge === "bottom"
                  ? `to fly in the side-B setup after the side-B pocket and before the side-B profile ` +
                    `(without a ready flip setup it is named not flown at plan), `
                  : `after the pocket and before the profile, `) +
                `pocket outline at the wall radius and sharp rim remainder uncut`
              : `axis over exactly the measured arc with feathered entry/exit at the terminations, ` +
                `profile at the wall outline over the span and sharp elsewhere` +
                (arcEdge === "bottom"
                  ? `, to fly in the side-B setup before the side-B profile ` +
                    `(without a ready flip setup it is named not flown at plan)`
                  : "")) +
            ` (opt out with config chamfer.fly=false)`,
        );
        continue;
      }
      if (semi < 5 || semi > 85) {
        claim();
        ambiguous(
          `cone ring at (${fmt(cx)},${fmt(cy)}) semi-angle ${pyFormatFixed(semi, 1)} deg is a ledge/draft, not a chamfer a V-bit flies`,
        );
        continue;
      }
      if (!(height >= 0.2) || !(width >= 0.2) || !(narrowR > 0.2)) {
        claim();
        ambiguous(
          `cone ring at (${fmt(cx)},${fmt(cy)}) width ${fmt(width)} mm x height ${fmt(height)} mm is below the measurable 0.20 mm floor`,
        );
        continue;
      }
      const included = 2 * semi;
      const hole = holes.find(
        (h) =>
          Math.abs(h.cx - cx) < 0.05 && Math.abs(h.cy - cy) < 0.05 &&
          Math.abs(h.dia - 2 * narrowR) <= 0.3,
      );
      if (atTop && atBottom) {
        claim();
        ambiguous(
          `circular wall at (${fmt(cx)},${fmt(cy)}) is a full-height taper (cone R${fmt(narrowR)}..R${fmt(wideR)} over ` +
            `${fmt(thickness)} mm, no vertical wall band) — a tapered/draft wall, not an edge chamfer ring`,
        );
        continue;
      }
      // Bottom ring (v428bottomedgesideb): measured
      // exactly like the top ring below (wall band ABOVE
      // the cone instead of below it) and emitted as a
      // SIDE_B layer plan synthesis flies only in a ready
      // flip setup — never from side A. A hole cone stays
      // countersink-owned, never double-flown.
      const ringEdge: "top" | "bottom" =
        atBottom && !atTop ? "bottom" : "top";
      if (ringEdge === "bottom") {
        // A hole cone is countersink-owned: claim it only
        // when the countersink path is off (we name it);
        // when it is on, that path flies/names it.
        if (!hole || !opts.countersinkFly?.fly) claim();
        if (hole) {
          if (!opts.countersinkFly?.fly) {
            flags.push(
              `chamfer_not_flown: bottom cone at (${fmt(cx)},${fmt(cy)}) over hole D${fmt(hole.dia)} is a bottom countersink — ` +
                `countersink-owned, NOT FLOWN as a circular chamfer; enable config countersink.fly (it names the side-B remedy) or countersink on the drill press`,
            );
          }
          continue;
        }
      } else if (!atTop) {
        // Pocket-floor hole cone (v428bottomcountersink):
        // countersink-owned exactly like the top/bottom
        // hole cone — claim/name only when the countersink
        // path is off; when on, that path flies/names it.
        if (hole) {
          if (!opts.countersinkFly?.fly) {
            claim();
            flags.push(
              `chamfer_not_flown: cone at (${fmt(cx)},${fmt(cy)}) Z ${fmt(z0)}..${fmt(z1)} over hole D${fmt(hole.dia)} is a pocket-floor countersink — ` +
                `countersink-owned, never flown as a circular chamfer; enable config countersink.fly with a matching V-bit or countersink on the drill press`,
            );
          }
          continue;
        }
        claim();
        ambiguous(
          `cone ring at (${fmt(cx)},${fmt(cy)}) Z ${fmt(z0)}..${fmt(z1)} does not open on the top face ` +
            `(pocket-floor/internal cone) — not flown from the top setup`,
        );
        continue;
      }
      if (ringEdge === "top" && hole) {
        if (!opts.countersinkFly?.fly) claim();
        if (!opts.countersinkFly?.fly) {
          flags.push(
            `chamfer_not_flown: cone at (${fmt(cx)},${fmt(cy)}) top R${fmt(wideR)} over hole D${fmt(hole.dia)} is a hole countersink — ` +
              `countersink-owned, never flown as a circular chamfer; enable config countersink.fly with a matching V-bit or countersink on the drill press`,
          );
        }
        continue;
      }
      const outerWall = ringEdge === "bottom"
        ? wallAbove(cx, cy, wideR, z1)
        : wallBelow(cx, cy, wideR, z0);
      const innerWall = ringEdge === "bottom"
        ? wallAbove(cx, cy, narrowR, z1)
        : wallBelow(cx, cy, narrowR, z0);
      if (outerWall === innerWall) {
        claim();
        ambiguous(
          outerWall
            ? `cone ring at (${fmt(cx)},${fmt(cy)}) R${fmt(narrowR)}..R${fmt(wideR)} has vertical walls at both radii — a groove/taper between walls, not an edge chamfer ring`
            : `cone ring at (${fmt(cx)},${fmt(cy)}) R${fmt(narrowR)}..R${fmt(wideR)} height ${fmt(height)} mm has no vertical wall band ${ringEdge === "bottom" ? "above" : "below"} it — a tapered/draft wall, not an edge chamfer ring`,
        );
        continue;
      }
      claim();
      const ring: "outer" | "pocket" = outerWall ? "outer" : "pocket";
      const contourR = outerWall ? narrowR : wideR;
      const wallR = outerWall ? wideR : narrowR;
      // Profile/pocket outline at the wall radius whether
      // flown or not: a disc profile already is the wall
      // circle (silhouette); top+bottom rings leave the
      // silhouette at the top circle — correct it to the
      // wall. A boss/pocket profile is not this circle and
      // stands. The stale silhouette flags are replaced by
      // the ring flag when the profile is this disc.
      if (ring === "outer") {
        const profCircles = profileSegs.filter(
          (sg) => sg.kind === "circle" || sg.kind === "arc",
        );
        const profIsDisc =
          profileSegs.length > 0 &&
          profCircles.length === profileSegs.length &&
          profCircles.every(
            (sg) =>
              (sg.kind === "circle" || sg.kind === "arc") &&
              Math.abs(sg.c.x - cx) < 0.1 && Math.abs(sg.c.y - cy) < 0.1 &&
              sg.r >= contourR - 0.15 && sg.r <= wallR + 0.15,
          );
        if (profIsDisc) {
          const profR = Math.max(
            ...profCircles.map((sg) => (sg.kind === "circle" || sg.kind === "arc" ? sg.r : 0)),
          );
          if (profR < wallR - 0.05) {
            profileSegs = [{ kind: "circle", c: { x: cx, y: cy }, r: wallR }];
            profilePoly = Array.from({ length: 128 }, (_, i) => {
              const a = (i / 128) * 2 * Math.PI;
              return { x: cx + wallR * Math.cos(a), y: cy + wallR * Math.sin(a) };
            });
            profileSource =
              `wall outline (circular chamfer ring wall R${fmt(wallR)} at (${fmt(cx)},${fmt(cy)}))`;
          }
          for (let i = flags.length - 1; i >= 0; i--) {
            if (
              flags[i]!.startsWith("SILHOUETTE UNION HAS") ||
              flags[i]!.startsWith("PROFILE OUTLINE DIFFERS") ||
              flags[i]!.startsWith("VERTICAL WALLS EXTEND")
            ) {
              flags.splice(i, 1);
            }
          }
        }
      }
      const pocketFloorZ = ring === "pocket" && ringEdge === "top"
        ? pockets
            .filter(
              (pk) =>
                !pk.suppressed && pk.z < z0 - 0.05 &&
                pk.poly.length &&
                Math.abs((Math.min(...pk.poly.map((q) => q.x)) + Math.max(...pk.poly.map((q) => q.x))) / 2 - cx) < 0.5 &&
                Math.abs((Math.min(...pk.poly.map((q) => q.y)) + Math.max(...pk.poly.map((q) => q.y))) / 2 - cy) < 0.5,
            )
            .map((pk) => pk.z)
            .sort((a, b) => b - a)[0]
        : undefined;
      // Bottom pocket rim: the tip flies toward the
      // bottom pocket's ceiling — cap the margin by half
      // the cone-top-to-ceiling gap, mirrored.
      const pocketCeilingZ = ring === "pocket" && ringEdge === "bottom"
        ? bottomFeatures
            .filter(
              (bf) =>
                bf.type === "pocket" && bf.floor_z_mm > z1 + 0.05 &&
                Math.abs((bf.footprint_mm[0] + bf.footprint_mm[2]) / 2 - cx) < 0.5 &&
                Math.abs((bf.footprint_mm[1] + bf.footprint_mm[3]) / 2 - cy) < 0.5,
            )
            .map((bf) => bf.floor_z_mm)
            .sort((a, b) => a - b)[0]
        : undefined;
      const tipMargin = Math.min(
        0.25,
        (thickness - height) / 2,
        pocketFloorZ !== undefined ? Math.max(0, (z0 - pocketFloorZ) / 2) : 0.25,
        pocketCeilingZ !== undefined ? Math.max(0, (pocketCeilingZ - z1) / 2) : 0.25,
      );
      const measured =
        `circular ${ringEdge === "bottom" ? "bottom " : ""}${ring === "pocket" ? "pocket-rim" : "outer"} chamfer ring at centre (${fmt(cx)},${fmt(cy)}), ` +
        `contour R${fmt(contourR)}, wall R${fmt(wallR)}, width ${fmt(width)} mm x height ${fmt(height)} mm, ` +
        `face ${pyFormatFixed(semi, 1)} deg from vertical, included angle ${pyFormatFixed(included, 1)} deg, ` +
        `${ring === "pocket" ? "pocket outline" : "profile"} at the wall radius`;
      const { tool, notFlown } = selectVBit({
        cfg: flyCfg,
        included,
        needRadius: (angle) =>
          (height + tipMargin) * Math.tan(((angle / 2) * Math.PI) / 180),
        feature: "circular chamfer ring",
        configKey: "chamfer",
        reachPhrase: (angle) =>
          `height ${fmt(height)} mm + tip margin ${fmt(tipMargin)} mm at ` +
          `${pyFormatFixed(angle, 1)} deg needs radius ` +
          `${fmt((height + tipMargin) * Math.tan(((angle / 2) * Math.PI) / 180))} mm`,
      });
      if (tool === null) {
        flags.push(
          `chamfer_not_flown: ${measured} — NOT FLOWN: ${notFlown}; ` +
            `the chamfer stays in the post-processing plan`,
        );
        continue;
      }
      let layerName = ring === "pocket"
        ? `CHAMFER_POCKET_RING${ringEdge === "bottom" ? "_SIDE_B" : ""}_R${fmt(contourR)}_W${fmt(width)}_H${fmt(height)}`
        : `CHAMFER_RING${ringEdge === "bottom" ? "_SIDE_B" : ""}_R${fmt(contourR)}_W${fmt(width)}_H${fmt(height)}`;
      if (chamferDetections.some((d) => d.layerName === layerName)) {
        layerName += `_X${fmt(cx)}_Y${fmt(cy)}`;
      }
      chamferDetections.push({
        edge: ringEdge,
        segs: [{ kind: "circle", c: { x: cx, y: cy }, r: contourR }],
        poly: Array.from({ length: 128 }, (_, i) => {
          const a = (i / 128) * 2 * Math.PI;
          return { x: cx + contourR * Math.cos(a), y: cy + contourR * Math.sin(a) };
        }),
        widthMm: width,
        heightMm: height,
        faceAngleDeg: semi,
        includedDeg: included,
        tipMarginMm: tipMargin,
        toolAngleDeg: tool.angle,
        toolDiaMm: tool.dia,
        toolSource: tool.source,
        layerName,
        ring,
        cx,
        cy,
        contourRadiusMm: contourR,
        wallRadiusMm: wallR,
      });
      chamferFaces.add(info.face);
      flags.push(
        `chamfer_detected: ${measured} — ${layerName} layer proposed with ` +
          `${pyFormatFixed(tool.angle, 1)} deg V-bit dia ${fmt(tool.dia)} mm from ${tool.source}, ` +
          `axis offset ${ring === "pocket" ? "inward" : "outward"} from the contour ` +
          (ringEdge === "bottom"
            ? `to fly in the side-B setup before the side-B profile` +
              (ring === "pocket" ? " and after the side-B pocket" : "") +
              ` (without a ready flip setup it is named not flown at plan)`
            : `before the profile` + (ring === "pocket" ? " and after the pocket" : "")) +
          ` (opt out with config chamfer.fly=false)`,
      );
    }
  }

  // Bottom pocket floor lookup (v428bottompocketthread):
  // the censused bottom pocket whose floor plane is z
  // and whose outline/footprint contains the axis (the
  // axis sits in its own hole/cone inner wire, so
  // containment reads the outer outline only). Smallest
  // such pocket wins (nested floors). Clearance is the
  // axis to the nearest pocket wall/island, excluding
  // the hole's own opening inner wire.
  const bottomPocketAt = (z: number, cx: number, cy: number) =>
    bottomFeatures
      .filter(
        (bf) =>
          bf.type === "pocket" &&
          Math.abs(bf.floor_z_mm - z) <= 0.06 &&
          (bf.outline_mm
            ? pointInOutlinePolygon(cx, cy, bf.outline_mm.outer)
            : cx >= bf.footprint_mm[0] && cx <= bf.footprint_mm[2] &&
              cy >= bf.footprint_mm[1] && cy <= bf.footprint_mm[3]),
      )
      .sort(
        (a, b) =>
          Math.abs((a.footprint_mm[2] - a.footprint_mm[0]) *
            (a.footprint_mm[3] - a.footprint_mm[1])) -
          Math.abs((b.footprint_mm[2] - b.footprint_mm[0]) *
            (b.footprint_mm[3] - b.footprint_mm[1])),
      )[0];
  const bottomPocketClearance = (
    bf: BottomFeature, cx: number, cy: number, ownDiaMm: number,
  ): number => {
    const segDist = (poly: [number, number][]): number => {
      let best = Infinity;
      for (let i = 0; i < poly.length; i++) {
        const [ax, ay] = poly[i]!;
        const [bx, by] = poly[(i + 1) % poly.length]!;
        const dx = bx - ax, dy = by - ay;
        const t = dx * dx + dy * dy > 0
          ? Math.max(0, Math.min(1,
              ((cx - ax) * dx + (cy - ay) * dy) / (dx * dx + dy * dy)))
          : 0;
        best = Math.min(best, Math.hypot(cx - (ax + t * dx), cy - (ay + t * dy)));
      }
      return best;
    };
    if (!bf.outline_mm) {
      return Math.min(
        cx - bf.footprint_mm[0], bf.footprint_mm[2] - cx,
        cy - bf.footprint_mm[1], bf.footprint_mm[3] - cy,
      );
    }
    let best = segDist(bf.outline_mm.outer);
    for (const ip of bf.outline_mm.inners) {
      if (!ip.length) continue;
      const xs = ip.map((q) => q[0]);
      const ys = ip.map((q) => q[1]);
      const ownOpening =
        Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - cx) < 0.1 &&
        Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - cy) < 0.1 &&
        Math.abs(Math.max(...xs) - Math.min(...xs) - ownDiaMm) < 0.2;
      if (ownOpening) continue;
      best = Math.min(
        best,
        pointInOutlinePolygon(cx, cy, ip) ? 0 : segDist(ip),
      );
    }
    return best;
  };

  // ---- modeled hole countersink (v428countersinkfly
  // top, v428bottomcountersink bottom + pocket-floor,
  // v428bottompocketthread bottom pocket-floor):
  // opt-in only (config countersink.fly=true; default off
  // leaves every flag/layer byte-identical). A countersink
  // is a vertical cone face widening toward its opening
  // face from a coaxial cylindrical hole: cone opening
  // dia from the face bbox, depth from its Z span,
  // included angle twice the semi-angle, narrow dia =
  // opening dia - 2*depth*tan(semi) must meet the hole
  // dia at the cone's narrow end. It flies only with a
  // config/crib V-bit matching the included angle within
  // tolerance and reaching the cone opening radius (the
  // shared selectVBit rule, tool data never invented);
  // the bit plunges on the hole axis to the cone apex.
  // Top: after the drill, before the profile. Bottom:
  // COUNTERSINK_SIDE_B layer plan synthesis flies only
  // in a ready flip setup with flown side-B work, after
  // the side-B pocket/drill, before the side-B profile
  // (no flip / no flown work / registration-hole or tab
  // collision strips + names there, never side A).
  // Pocket-floor: opening in a measured pocket floor,
  // COUNTERSINK_POCKET layer at the pocket start depth
  // depending on the pocket, after pocket clearing and
  // the drill corrected to start at that floor, before
  // the profile. Bottom pocket-floor: opening in a
  // measured bottom pocket floor,
  // COUNTERSINK_SIDE_B_POCKET layer at the pocket depth
  // from the bottom face, plan synthesis flies it only
  // side B after the side-B pocket/drill (blind drill
  // census corrected to that floor), before the
  // side-B profile / thread that starts above it. No/mismatched/wider-than-reach tool,
  // tip past the far face or into the blind hole
  // floor/ceiling: countersink_not_flown named with the
  // remedy, post entry stands. Flat counterbore/
  // spotface (top, bottom, or pocket-floor), taper/
  // reamer (no coaxial cylinder), clipped cone (edge/
  // pocket-wall overlap), cone opening on no measured
  // face or not meeting the hole: countersink_ambiguous
  // named, no layer guessed.
  interface CountersinkDetection {
    cx: number;
    cy: number;
    holeDiaMm: number;
    topDiaMm: number;
    depthMm: number;
    includedDeg: number;
    apexDepthMm: number;
    toolAngleDeg: number;
    toolDiaMm: number;
    toolSource: string;
    layerName: string;
    edge: "top" | "bottom" | "pocket_floor" | "bottom_pocket_floor";
    openingZMm: number;
    startDepthMm: number;
    dependsOn?: string;
  }
  const countersinkDetections: CountersinkDetection[] = [];
  const countersinkFaces = new Set<FaceRec>();
  if (opts.countersinkFly?.fly) {
    const flyCfg = opts.countersinkFly;
    const ambiguous = (why: string): void => {
      flags.push(
        `countersink_ambiguous: ${why}; no countersink layer proposed (named, not guessed; opt out with config countersink.fly=false)`,
      );
    };
    const notFlownFlag = (measured: string, why: string): void => {
      flags.push(
        `countersink_not_flown: ${measured} — NOT FLOWN: ${why}; ` +
          `the countersink stays in the post-processing plan`,
      );
    };
    // Flat counterbore / spotface: a wider coaxial drill
    // over/under a hole is already flown as drill layers
    // (top), a censused side-B drill (bottom), or a
    // pocket-floor drill — name it as not-a-cone so the
    // opt-in census is complete, never propose a
    // countersink for it.
    const counterboreNamed = new Set<string>();
    for (const w of holes) {
      for (const h of holes) {
        if (w === h || w.dia <= h.dia) continue;
        if (Math.abs(w.cx - h.cx) >= 0.05 || Math.abs(w.cy - h.cy) >= 0.05) continue;
        let where: string | null = null;
        let depthMm = 0;
        if (
          Math.abs(w.z1 - zmax) < 0.05 && w.z0 > zmin + 0.05 &&
          h.kind === "thru"
        ) {
          where = "flat counterbore/spotface";
          depthMm = zmax - w.z0;
        } else if (
          Math.abs(w.z0 - zmin) < 0.05 && Math.abs(h.z0 - w.z1) < 0.05 &&
          w.z1 < zmax - 0.05
        ) {
          where = "bottom flat counterbore/spotface";
          depthMm = w.z1 - zmin;
        } else if (
          Math.abs(h.z1 - w.z0) < 0.05 &&
          pockets.some(
            (pk) =>
              !pk.suppressed && pk.poly.length &&
              Math.abs(pk.z - w.z1) < 0.05 &&
              pointInPolygon(w.cx, w.cy, pk.poly),
          )
        ) {
          where = "pocket-floor flat counterbore/spotface";
          depthMm = w.z1 - w.z0;
        } else if (
          Math.abs(h.z0 - w.z1) < 0.05 &&
          w.z0 > zmin + 0.05 &&
          bottomPocketAt(w.z0, w.cx, w.cy) !== undefined
        ) {
          where = "bottom pocket-floor flat counterbore/spotface";
          depthMm = w.z1 - w.z0;
        }
        if (where === null) continue;
        const key = `${where}:${fmt(h.cx)},${fmt(h.cy)}`;
        if (counterboreNamed.has(key)) continue;
        counterboreNamed.add(key);
        ambiguous(
          `${where} D${fmt(w.dia)} depth ${fmt(depthMm)} mm over hole ` +
            `D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) — a flat floor, not a countersink cone; ` +
            `the counterbore drills as classified`,
        );
      }
    }
    for (const info of nonprismInfo) {
      if (info.kind !== "taper") continue;
      // v428circularchamfer: a cone the circular-ring
      // census claimed is never re-named/double-flown here.
      if (circularClaimedFaces.has(info.face)) continue;
      const cx = info.cx ?? info.face.center.x;
      const cy = info.cy ?? info.face.center.y;
      const z0 = info.z0 ?? info.face.bbox.zmin;
      const z1 = info.z1 ?? info.face.bbox.zmax;
      const semi = info.semiAngleDeg ?? 0;
      const included = 2 * semi;
      const depth = z1 - z0;
      const fb = info.face.bbox;
      const bw = fb.xmax - fb.xmin;
      const bh = fb.ymax - fb.ymin;
      const wideR = Math.max(bw, bh) / 2;
      const tanHalf = Math.tan((semi * Math.PI) / 180);
      const narrowDia = 2 * (wideR - depth * tanHalf);
      const atTop = Math.abs(z1 - zmax) <= 0.06;
      const atBottom = Math.abs(z0 - zmin) <= 0.06;
      const axis = info.axis;
      if (!axis || Math.abs(Math.abs(axis[2]!) - 1.0) > 1e-3) {
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) Z ${fmt(z0)}..${fmt(z1)} has a non-vertical axis — not a hole countersink a top-setup V-bit flies`,
        );
        continue;
      }
      const clipped =
        Math.abs(bw - bh) > 0.1 ||
        Math.abs((fb.xmin + fb.xmax) / 2 - cx) > 0.1 ||
        Math.abs((fb.ymin + fb.ymax) / 2 - cy) > 0.1;
      if (clipped) {
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) wide dia ${fmt(2 * wideR)} mm depth ${fmt(depth)} mm is clipped ` +
            `(face bbox ${fmt(bw)}x${fmt(bh)} mm, not a full circle — overlapping edge/pocket or partial cone)`,
        );
        continue;
      }
      if (semi < 5 || semi > 85) {
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) semi-angle ${pyFormatFixed(semi, 1)} deg is a ledge/draft, not a countersink a V-bit flies`,
        );
        continue;
      }
      if (!(depth >= 0.2) || !(wideR - narrowDia / 2 >= 0.2)) {
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) depth ${fmt(depth)} mm is below the measurable 0.20 mm floor`,
        );
        continue;
      }
      const coaxial = holes.filter(
        (h) => Math.abs(h.cx - cx) < 0.05 && Math.abs(h.cy - cy) < 0.05,
      );
      const hole = coaxial
        .slice()
        .sort((a, b) => Math.abs(a.dia - narrowDia) - Math.abs(b.dia - narrowDia))[0];
      // Opening face: top face, bottom face, or a measured
      // pocket floor the cone opens in (smallest such
      // pocket containing the axis).
      const pocketFloor = !atTop && !atBottom
        ? pockets
            .filter(
              (pk) =>
                !pk.suppressed && pk.poly.length &&
                Math.abs(pk.z - z1) <= 0.06 &&
                pointInPolygon(cx, cy, pk.poly),
            )
            .sort(
              (a, b) =>
                Math.abs(polyArea(a.poly)) - Math.abs(polyArea(b.poly)),
            )[0]
        : undefined;
      // Bottom pocket-floor cone: wide end opens in the
      // measured bottom pocket floor (z0 is that floor).
      const bottomPocketFloor = !atTop && !atBottom && !pocketFloor
        ? bottomPocketAt(z0, cx, cy)
        : undefined;
      const edge: CountersinkDetection["edge"] | null =
        atBottom && !atTop
          ? "bottom"
          : atTop && !atBottom
            ? "top"
            : pocketFloor
              ? "pocket_floor"
              : bottomPocketFloor
                ? "bottom_pocket_floor"
                : null;
      const openingZ =
        edge === "bottom" ? zmin
          : edge === "pocket_floor" ? pocketFloor!.z
            : edge === "bottom_pocket_floor" ? bottomPocketFloor!.floor_z_mm
              : zmax;
      const measured =
        edge === "bottom"
          ? `bottom countersink at (${fmt(cx)},${fmt(cy)}): hole D${fmt(hole?.dia ?? narrowDia)}, ` +
            `cone opening D${fmt(2 * wideR)} depth ${fmt(depth)} mm, included angle ` +
            `${pyFormatFixed(included, 1)} deg`
          : edge === "pocket_floor"
            ? `pocket-floor countersink at (${fmt(cx)},${fmt(cy)}): hole D${fmt(hole?.dia ?? narrowDia)}, ` +
              `cone opening D${fmt(2 * wideR)} depth ${fmt(depth)} mm in pocket floor Z ${fmt(openingZ)}, ` +
              `included angle ${pyFormatFixed(included, 1)} deg`
            : edge === "bottom_pocket_floor"
              ? `bottom pocket-floor countersink at (${fmt(cx)},${fmt(cy)}): hole D${fmt(hole?.dia ?? narrowDia)}, ` +
                `cone opening D${fmt(2 * wideR)} depth ${fmt(depth)} mm in bottom pocket floor Z ${fmt(openingZ)}, ` +
                `included angle ${pyFormatFixed(included, 1)} deg`
              : `countersink at (${fmt(cx)},${fmt(cy)}): hole D${fmt(hole?.dia ?? narrowDia)}, ` +
              `cone top D${fmt(2 * wideR)} depth ${fmt(depth)} mm, included angle ` +
              `${pyFormatFixed(included, 1)} deg`;
      if (atTop && atBottom) {
        ambiguous(
          `tapered hole at (${fmt(cx)},${fmt(cy)}): cone D${fmt(narrowDia)}..D${fmt(2 * wideR)} over the full ` +
            `${fmt(thickness)} mm thickness with no cylindrical hole under it — a taper/reamer, not a countersink`,
        );
        continue;
      }
      if (edge === null) {
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) Z ${fmt(z0)}..${fmt(z1)} does not open on the top face, ` +
            `the bottom face, or a measured top/bottom pocket floor (internal cone) — not flown from either setup`,
        );
        continue;
      }
      if (!hole) {
        ambiguous(
          `tapered hole at (${fmt(cx)},${fmt(cy)}): cone opening D${fmt(2 * wideR)} depth ${fmt(depth)} mm ` +
            `included ${pyFormatFixed(included, 1)} deg has no coaxial cylindrical hole at its narrow end — a taper/reamer, not a countersink`,
        );
        continue;
      }
      if (Math.abs(hole.dia - narrowDia) > 0.15) {
        ambiguous(
          `cone at (${fmt(cx)},${fmt(cy)}) narrow dia D${fmt(narrowDia)} does not meet the coaxial hole D${fmt(hole.dia)} — the cone/hole association is not measurable`,
        );
        continue;
      }
      const narrowZ = edge === "bottom" || edge === "bottom_pocket_floor" ? z1 : z0;
      if (hole.z0 > narrowZ + 0.05 || hole.z1 < narrowZ - 0.05) {
        ambiguous(
          `${measured} — the coaxial hole D${fmt(hole.dia)} Z ${fmt(hole.z0)}..${fmt(hole.z1)} does not reach the cone narrow end Z ${fmt(narrowZ)}, so the cone/hole association is not measurable`,
        );
        continue;
      }
      if (
        profilePoly.length &&
        (!pointInPolygon(cx, cy, profilePoly) ||
          distToPolyBoundary(cx, cy, profilePoly) < wideR - 0.05)
      ) {
        ambiguous(
          `${measured} — the cone opening circle crosses the profile outline (overlapping edge), so the full cone cannot fly`,
        );
        continue;
      }
      if (
        edge === "pocket_floor" &&
        (distToPolyBoundary(cx, cy, pocketFloor!.poly) < wideR - 0.05 ||
          pocketFloor!.innerPolys.some((ip) => {
            if (!ip.length) return false;
            // The cone's own opening wire in the floor is
            // an inner wire centred on the axis at the
            // opening dia — not an island obstruction.
            const xs = ip.map((q) => q.x);
            const ys = ip.map((q) => q.y);
            const ownOpening =
              Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - cx) < 0.1 &&
              Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - cy) < 0.1 &&
              Math.abs(Math.max(...xs) - Math.min(...xs) - 2 * wideR) < 0.2 &&
              Math.abs(Math.max(...ys) - Math.min(...ys) - 2 * wideR) < 0.2;
            return (
              !ownOpening &&
              (pointInPolygon(cx, cy, ip) ||
                distToPolyBoundary(cx, cy, ip) < wideR - 0.05)
            );
          }))
      ) {
        ambiguous(
          `${measured} — the cone opening circle crosses the pocket wall/island, so the full cone cannot fly in the pocket floor`,
        );
        continue;
      }
      if (
        edge === "bottom_pocket_floor" &&
        bottomPocketClearance(bottomPocketFloor!, cx, cy, 2 * wideR) < wideR - 0.05
      ) {
        ambiguous(
          `${measured} — the cone opening circle crosses the bottom pocket wall/island, so the full cone cannot fly in the bottom pocket floor`,
        );
        continue;
      }
      const pocketOverlap = pockets.some(
        (pk) =>
          pk !== pocketFloor &&
          !pk.suppressed &&
          pk.poly.length &&
          pk.z > z0 + 0.05 &&
          pk.z < (edge === "bottom" || edge === "bottom_pocket_floor" ? z1 : openingZ) - 0.05 &&
          (pointInPolygon(cx, cy, pk.poly) ||
            distToPolyBoundary(cx, cy, pk.poly) < wideR),
      );
      if (pocketOverlap) {
        ambiguous(
          `${measured} — the cone overlaps a pocket cut into its depth band, so the full cone cannot fly`,
        );
        continue;
      }
      const { tool, notFlown } = selectVBit({
        cfg: flyCfg,
        included,
        needRadius: () => wideR,
        feature: "countersink",
        configKey: "countersink",
        reachPhrase: (angle) =>
          `cone opening dia ${fmt(2 * wideR)} mm at ${pyFormatFixed(angle, 1)} deg ` +
          `needs bit radius ${fmt(wideR)} mm`,
      });
      if (tool === null) {
        notFlownFlag(measured, notFlown ?? "no matching V-bit");
        continue;
      }
      const apexDepth = wideR / tanHalf;
      const bottomSide = edge === "bottom" || edge === "bottom_pocket_floor";
      const apexZ = bottomSide ? openingZ + apexDepth : openingZ - apexDepth;
      if (bottomSide ? apexZ > zmax + 0.05 : apexZ < zmin - 0.05) {
        notFlownFlag(
          measured,
          `the V-bit tip apex Z ${fmt(apexZ)} would exit the ${bottomSide ? "top" : "bottom"} face ` +
            `Z ${fmt(bottomSide ? zmax : zmin)} — the cone is too deep for the part thickness; ` +
            `countersink on the drill press`,
        );
        continue;
      }
      if (bottomSide && hole.z1 < apexZ - 0.05) {
        notFlownFlag(
          measured,
          `the blind hole ceiling Z ${fmt(hole.z1)} sits below the cone apex Z ${fmt(apexZ)} — ` +
            `the V-bit tip would gouge the hole ceiling; deepen the hole or countersink on the drill press`,
        );
        continue;
      }
      if (!bottomSide && hole.z0 > apexZ + 0.05) {
        notFlownFlag(
          measured,
          `the blind hole floor Z ${fmt(hole.z0)} sits above the cone apex Z ${fmt(apexZ)} — ` +
            `the V-bit tip would gouge the hole floor; deepen the hole or countersink on the drill press`,
        );
        continue;
      }
      const layerName =
        edge === "bottom"
          ? `COUNTERSINK_SIDE_B_D${fmt(2 * wideR)}_H${fmt(hole.dia)}_A${pyFormatFixed(included, 0)}`
          : edge === "bottom_pocket_floor"
            ? `COUNTERSINK_SIDE_B_POCKET_D${fmt(2 * wideR)}_H${fmt(hole.dia)}_A${pyFormatFixed(included, 0)}`
            : edge === "pocket_floor"
              ? `COUNTERSINK_POCKET_D${fmt(2 * wideR)}_H${fmt(hole.dia)}_A${pyFormatFixed(included, 0)}`
              : `COUNTERSINK_D${fmt(2 * wideR)}_H${fmt(hole.dia)}_A${pyFormatFixed(included, 0)}`;
      // Pocket-floor hole correction: the hole under the
      // cone opens in the pocket floor (through the cone),
      // not on the bottom face — re-census it as an
      // internal drill from that floor so it drills after
      // the pocket instead of standing as second-side
      // work. Only on the flown path (default off and
      // not-flown keep the base census byte-identical).
      if (edge === "pocket_floor" && Math.abs(hole.z1 - z0) <= 0.05) {
        hole.kind = "internal";
        hole.z1 = openingZ;
      }
      // Bottom pocket-floor blind hole correction: the
      // hole above the cone opens in the bottom pocket
      // floor (through the cone) — re-census it as a
      // side-B drill from that floor. A thru hole keeps
      // its top drill (through side-B census would be
      // excluded as through work). Only on flown path.
      if (edge === "bottom_pocket_floor" &&
          hole.z1 < zmax - 0.05 && Math.abs(hole.z0 - z1) <= 0.05) {
        hole.kind = "internal";
        hole.z0 = openingZ;
      }
      countersinkDetections.push({
        cx,
        cy,
        holeDiaMm: hole.dia,
        topDiaMm: 2 * wideR,
        depthMm: depth,
        includedDeg: included,
        apexDepthMm: apexDepth,
        toolAngleDeg: tool.angle,
        toolDiaMm: tool.dia,
        toolSource: tool.source,
        layerName,
        edge,
        openingZMm: openingZ,
        startDepthMm: edge === "pocket_floor" ? zmax - openingZ
          : edge === "bottom_pocket_floor" ? openingZ - zmin : 0,
        ...(edge === "pocket_floor"
          ? { dependsOn: pocketLayerName(pocketFloor!) }
          : {}),
      });
      countersinkFaces.add(info.face);
      flags.push(
        `countersink_detected: ${measured} — ${layerName} layer proposed with ` +
          `${pyFormatFixed(tool.angle, 1)} deg V-bit dia ${fmt(tool.dia)} mm from ${tool.source}, ` +
          (edge === "bottom" || edge === "bottom_pocket_floor"
            ? `plunged on the hole axis in the side-B flip setup after the side-B pocket/drill ` +
              `and before the side-B profile (without a ready flip setup with flown side-B work ` +
              `it is named not flown at plan) `
            : edge === "pocket_floor"
              ? `plunged on the hole axis after the pocket clearing and the drill from the pocket floor, ` +
                `before the profile `
              : `plunged on the hole axis after the drill `) +
          `(opt out with config countersink.fly=false)`,
      );
    }
  }

  // ---- internal thread milling (v428threadmilling top,
  // v428bottomthreadmilling bottom,
  // v428pocketfloorthread pocket floor,
  // v428bottompocketthread bottom pocket floor,
  // v428counterborethread counterbore over thread on
  // the top/bottom/pocket floor): opt-in only (config
  // thread_milling.fly=true with a named metric thread;
  // default off leaves every flag/layer byte-identical,
  // threading unnamed). The census reads the drilled
  // holes measured from the solid (dia/depth/thru-blind/
  // axis): a hole matching the tap-drill dia (major -
  // pitch) within tolerance flies a helical pass only
  // with a recorded config/crib thread mill whose pitch
  // matches, dia enters the hole, and reach covers the
  // envelope bottom — tool data never invented. A
  // countersink cone on the same hole starts the thread
  // where the cone dia reaches the major (the cone flies
  // on its own layer, never double-flown). Opening-face
  // ownership is measured, never guessed: a blind hole
  // opening on the bottom face, or a thru/blind hole
  // under a measured bottom cone, is a bottom thread
  // (THREAD_SIDE_B layer, edge="bottom", flown only by
  // plan synthesis in a ready flip setup with flown
  // side-B work — no flip/no work/registration/tab
  // collision strips + names there, never side A); a
  // hole whose top is a measured top pocket floor
  // (blind below it or thru to the bottom, optionally
  // under a measured pocket-floor cone) is a
  // pocket-floor thread (THREAD_POCKET layer,
  // edge="pocket_floor", side A after pocket + drill +
  // countersink, before profile; wall clearance and
  // reach-from-top priced); a hole whose bottom is a
  // measured bottom pocket floor (blind above it or
  // thru to the top, optionally under a measured
  // bottom pocket-floor cone) is a bottom
  // pocket-floor thread (THREAD_SIDE_B_POCKET layer,
  // edge="bottom_pocket_floor", flown only by plan
  // synthesis in a ready flip setup with flown side-B
  // work after side-B pocket + drill + countersink,
  // before side-B profile; wall clearance and
  // reach-from-bottom priced); a plain thru/blind-top
  // hole is a top thread as before.
  // A counterbore over the thread (measured coaxial
  // wider cylinder whose flat floor the tap hole drops/
  // rises from — top, bottom side-B, or pocket floor)
  // flies from its floor after the counterbore drill +
  // tap drill corrected to that floor, reach priced
  // through the counterbore, groove disc clearing the
  // counterbore wall. A counterbore in a bottom pocket
  // floor is named not flown (bottom-pocket-floor
  // counterbore-over-thread is a future slice, never
  // guessed from either setup). Both-face/stepped
  // counterbores, counterbore+cone, non-coaxial/merged
  // counterbore opening, countersink cones on two faces,
  // oversize/undersize hole, shallow blind hole,
  // blind hole without runout clearance, profile-edge/
  // neighbour clearance, or a modeled freeform (helical
  // thread) face is named not flown / ambiguous with the
  // binding reason + remedy, and the drill-only output
  // stands — a bottom-owned hole is never top-flown.
  interface ThreadDetection {
    cx: number;
    cy: number;
    record: ThreadMillingRecord;
    layerName: string;
    edge: "top" | "bottom" | "pocket_floor" | "bottom_pocket_floor";
    openingZMm: number;
    layerStartDepthMm: number;
    dependsOn?: string;
    /** Counterbore drill layer the tap drill depends on
     * (v428counterborethread census correction). */
    counterboreDrillLayer?: string;
  }
  const threadDetections: ThreadDetection[] = [];
  if (opts.threadMilling?.fly) {
    const flyCfg = opts.threadMilling;
    const spec = parseThreadSpec(flyCfg.thread);
    if (!spec) {
      flags.push(
        `thread_milling_not_flown: thread spec ${JSON.stringify(flyCfg.thread)} is not a metric ` +
          `M<major>x<pitch> spec — NOT FLOWN: name the thread with its pitch ` +
          `(e.g. "M6x1.0") in config thread_milling.thread; the drilled holes stand`,
      );
    } else {
      const tolHole = flyCfg.hole_tolerance_mm ?? 0.15;
      const majorR = spec.major_dia_mm / 2;
      const notFlown = (measured: string, why: string): void => {
        flags.push(
          `thread_milling_not_flown: ${measured} — NOT FLOWN: ${why}; ` +
            `the drill-only output stands (hand tap the ${spec.thread} thread after the CNC cut)`,
        );
      };
      for (const h of holes) {
        // Candidate window: holes near the tap-drill size
        // are dispositioned by name; unrelated holes
        // (clearance, counterbore) are untouched.
        if (Math.abs(h.dia - spec.minor_dia_mm) > Math.max(1.5 * spec.pitch_mm, 1.5)) continue;
        // A wider coaxial hole over a matching hole is
        // its counterbore, dispositioned on that hole —
        // never re-named oversize here.
        const coaxial = holes.filter(
          (o) => o !== h &&
            Math.abs(o.cx - h.cx) < 0.05 && Math.abs(o.cy - h.cy) < 0.05,
        );
        if (coaxial.some((o) =>
          o.dia < h.dia && Math.abs(o.dia - spec.minor_dia_mm) <= tolHole)) continue;
        const measured =
          `${spec.thread} candidate hole D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) ` +
          `Z ${fmt(h.z0)}..${fmt(h.z1)} (${h.kind})`;
        if (Math.abs(h.dia - spec.minor_dia_mm) > tolHole) {
          notFlown(measured,
            h.dia > spec.minor_dia_mm
              ? `oversize hole: D${fmt(h.dia)} exceeds the ${spec.thread} tap-drill ` +
                `D${fmt(spec.minor_dia_mm)} (major D${fmt(spec.major_dia_mm)}) by more than ` +
                `${fmt(tolHole)} mm — the thread crest is already removed; remodel/drill ` +
                `the hole at the tap-drill dia or hand tap a larger thread`
              : `undersize hole: D${fmt(h.dia)} is below the ${spec.thread} tap-drill ` +
                `D${fmt(spec.minor_dia_mm)} by more than ${fmt(tolHole)} mm — drill the ` +
                `hole to the tap-drill dia before thread milling`);
          continue;
        }
        // Countersink cones on the same axis (measured,
        // whether or not the countersink layer flies): a
        // top cone (wide end at zmax) owns the thread from
        // the top face, a bottom cone (wide end at zmin)
        // owns it from the bottom face. Cones on both
        // faces leave the opening face ambiguous — named,
        // never guessed.
        const coneOn = (face: "top" | "bottom") =>
          nonprismInfo.find((info) => {
            if (info.kind !== "taper") return false;
            const cx = info.cx ?? info.face.center.x;
            const cy = info.cy ?? info.face.center.y;
            const z0 = info.z0 ?? info.face.bbox.zmin;
            const z1 = info.z1 ?? info.face.bbox.zmax;
            const ax = info.axis;
            return Math.abs(cx - h.cx) < 0.05 && Math.abs(cy - h.cy) < 0.05 &&
              (face === "top"
                ? Math.abs(z1 - zmax) <= 0.06 && z0 > zmin + 0.06
                : Math.abs(z0 - zmin) <= 0.06 && z1 < zmax - 0.06) &&
              !!ax && Math.abs(Math.abs(ax[2]!) - 1.0) <= 1e-3;
          });
        const topCone = coneOn("top");
        const bottomCone = coneOn("bottom");
        // Pocket-floor cone (v428pocketfloorthread): a
        // coaxial cone whose wide end opens in a measured
        // top pocket floor containing the axis.
        const pocketAt = (z: number) =>
          pockets
            .filter(
              (pk) =>
                !pk.suppressed && pk.poly.length &&
                Math.abs(pk.z - z) <= 0.06 &&
                pointInPolygon(h.cx, h.cy, pk.poly),
            )
            .sort(
              (a, b) =>
                Math.abs(polyArea(a.poly)) - Math.abs(polyArea(b.poly)),
            )[0];
        const pocketConeInfo = nonprismInfo.find((info) => {
          if (info.kind !== "taper") return false;
          const cx = info.cx ?? info.face.center.x;
          const cy = info.cy ?? info.face.center.y;
          const z0 = info.z0 ?? info.face.bbox.zmin;
          const z1 = info.z1 ?? info.face.bbox.zmax;
          const ax = info.axis;
          return Math.abs(cx - h.cx) < 0.05 && Math.abs(cy - h.cy) < 0.05 &&
            z1 < zmax - 0.06 && z1 > zmin + 0.06 && z0 > zmin + 0.06 &&
            !!ax && Math.abs(Math.abs(ax[2]!) - 1.0) <= 1e-3 &&
            pocketAt(z1) !== undefined;
        });
        // Bottom pocket-floor cone: coaxial cone whose
        // wide end opens in a measured bottom pocket
        // floor containing the axis.
        const bottomPocketConeInfo = nonprismInfo.find((info) => {
          if (info.kind !== "taper") return false;
          const cx = info.cx ?? info.face.center.x;
          const cy = info.cy ?? info.face.center.y;
          const z0 = info.z0 ?? info.face.bbox.zmin;
          const z1 = info.z1 ?? info.face.bbox.zmax;
          const ax = info.axis;
          return Math.abs(cx - h.cx) < 0.05 && Math.abs(cy - h.cy) < 0.05 &&
            z0 > zmin + 0.06 && z0 < zmax - 0.06 && z1 < zmax - 0.06 &&
            !!ax && Math.abs(Math.abs(ax[2]!) - 1.0) <= 1e-3 &&
            bottomPocketAt(z0, h.cx, h.cy) !== undefined;
        });
        const coneFaces = [
          ...(topCone ? ["top"] : []),
          ...(bottomCone ? ["bottom"] : []),
          ...(pocketConeInfo ? ["pocket floor"] : []),
          ...(bottomPocketConeInfo ? ["bottom pocket floor"] : []),
        ];
        if (coneFaces.length > 1) {
          flags.push(
            `thread_milling_ambiguous: ${measured} — countersink cones open on ` +
              `both the ${coneFaces.join(" and ")} faces of the same hole, so the thread ` +
              `opening face is ambiguous; no thread layer proposed (named, not ` +
              `guessed — hand tap the ${spec.thread} thread after the CNC cut, ` +
              `or remodel with a countersink on the threaded face only; ` +
              `opt out with config thread_milling.fly=false)`,
          );
          continue;
        }
        const cone = topCone ?? bottomCone ?? pocketConeInfo ??
          bottomPocketConeInfo;
        const coneEdge:
          "top" | "bottom" | "pocket_floor" | "bottom_pocket_floor" | null =
          bottomCone ? "bottom" : topCone ? "top"
            : pocketConeInfo ? "pocket_floor"
              : bottomPocketConeInfo ? "bottom_pocket_floor" : null;
        let csTopDia = 0;
        let csDepth = 0;
        let startDepth = 0;
        if (cone) {
          const z0 = cone.z0 ?? cone.face.bbox.zmin;
          const z1 = cone.z1 ?? cone.face.bbox.zmax;
          const fb = cone.face.bbox;
          csTopDia = Math.max(fb.xmax - fb.xmin, fb.ymax - fb.ymin);
          csDepth = z1 - z0;
          const tanHalf = Math.tan(((cone.semiAngleDeg ?? 0) * Math.PI) / 180);
          if (!(tanHalf > 0) || csTopDia <= spec.major_dia_mm) {
            notFlown(measured,
              `${coneEdge} countersink cone opening D${fmt(csTopDia)} depth ${fmt(csDepth)} mm on the same hole ` +
                `does not clear the ${spec.thread} major D${fmt(spec.major_dia_mm)} — the groove ` +
                `would cut through the cone; enlarge the countersink past the major dia or hand tap`);
            continue;
          }
          // Thread top where the cone dia reaches major,
          // measured from the cone's opening face.
          startDepth = (csTopDia / 2 - majorR) / tanHalf;
          // The hole cylinder must reach the cone narrow
          // end; a gap leaves the association unmeasured.
          const narrowZ = coneEdge === "bottom" ||
            coneEdge === "bottom_pocket_floor" ? z1 : z0;
          if (h.z0 > narrowZ + 0.05 || h.z1 < narrowZ - 0.05) {
            notFlown(measured,
              `${coneEdge} countersink cone opening D${fmt(csTopDia)} depth ${fmt(csDepth)} mm ` +
                `does not meet the hole cylinder Z ${fmt(h.z0)}..${fmt(h.z1)} at its narrow ` +
                `end Z ${fmt(narrowZ)} — the cone/hole association is not measurable; hand tap`);
            continue;
          }
        }
        // Counterbore over the thread
        // (v428counterborethread): a wider coaxial
        // cylinder whose flat floor the tap hole drops
        // from (top face / pocket floor) or rises from
        // (bottom face). Coaxiality is proven from the
        // hole centres (the coaxial list), the floor
        // plane from the cylinder end meeting the tap
        // hole — never assumed. Both-face counterbores
        // (the two cylinders merge into one wider thru
        // census), stepped counterbores (two wider
        // coaxial cylinders), counterbore+cone, and a
        // non-coaxial wider opening over the axis are
        // ambiguous named, never guessed.
        const widerCoax = coaxial.filter((o) => o.dia > h.dia + 0.05);
        const topCounterbore = widerCoax.find((o) =>
          Math.abs(o.z1 - zmax) < 0.05 && o.z0 > zmin + 0.05 &&
          o.z0 < zmax - 0.05 &&
          (h.z1 <= o.z0 + 0.05 || h.kind === "thru"));
        const bottomCounterbore = widerCoax.find((o) =>
          Math.abs(o.z0 - zmin) < 0.05 && o.z1 < zmax - 0.05 &&
          o.z1 > zmin + 0.05 && h.z0 >= o.z1 - 0.05);
        const pocketCounterbore = widerCoax.find((o) =>
          o.z1 < zmax - 0.05 && o.z1 > zmin + 0.05 &&
          o.z0 > h.z0 + 0.05 && h.z1 <= o.z0 + 0.05 &&
          pocketAt(o.z1) !== undefined);
        const mergedCounterbore = widerCoax.find((o) =>
          o.z0 <= zmin + 0.05 && o.z1 >= zmax - 0.05);
        const cboreCandidates = [
          ...(topCounterbore ? [{ hole: topCounterbore, edge: "top" as const }] : []),
          ...(bottomCounterbore ? [{ hole: bottomCounterbore, edge: "bottom" as const }] : []),
          ...(pocketCounterbore ? [{ hole: pocketCounterbore, edge: "pocket_floor" as const }] : []),
        ];
        if (mergedCounterbore || cboreCandidates.length > 1 ||
            widerCoax.length > 1) {
          flags.push(
            `thread_milling_ambiguous: ${measured} — counterbores open on ` +
              `both faces (or stepped wider coaxial cylinders D` +
              `${widerCoax.map((o) => fmt(o.dia)).join("/D")}) over the same hole, ` +
              `so the thread opening face is ambiguous; no thread layer ` +
              `proposed (named, not guessed — hand tap the ${spec.thread} ` +
              `thread after the CNC cut, or remodel with a counterbore on ` +
              `the threaded face only; opt out with config ` +
              `thread_milling.fly=false)`,
          );
          continue;
        }
        // Bottom pocket-floor counterbore over the
        // thread: wider coaxial cylinder opening in the
        // bottom pocket floor whose flat ceiling the tap
        // hole rises from — named, never flown.
        const bottomPocketCounterbore = coaxial.find((o) =>
          o.dia > h.dia && o.z0 > zmin + 0.05 &&
          o.z1 < zmax - 0.05 && h.z0 >= o.z1 - 0.05 &&
          bottomPocketAt(o.z0, h.cx, h.cy) !== undefined);
        if (bottomPocketCounterbore) {
          notFlown(measured,
            `bottom pocket-floor flat counterbore D${fmt(bottomPocketCounterbore.dia)} depth ` +
              `${fmt(bottomPocketCounterbore.z1 - bottomPocketCounterbore.z0)} mm in the bottom pocket floor ` +
              `over the hole — counterbore-over-thread ambiguity: the thread would ` +
              `start at the counterbore ceiling, not the measured bottom pocket floor, so it ` +
              `is not flown from either setup; thread before counterboring or hand tap the ` +
              `${spec.thread} thread after the CNC cut`);
          continue;
        }
        const cbore = cboreCandidates[0] ?? null;
        // Any coaxial taper on the axis (including a cone
        // in the counterbore floor the cone-face census
        // does not own) plus a counterbore: ambiguous.
        const anyCoaxCone = nonprismInfo.some((info) => {
          if (info.kind !== "taper") return false;
          const cx = info.cx ?? info.face.center.x;
          const cy = info.cy ?? info.face.center.y;
          const ax = info.axis;
          return Math.abs(cx - h.cx) < 0.05 &&
            Math.abs(cy - h.cy) < 0.05 &&
            !!ax && Math.abs(Math.abs(ax[2]!) - 1.0) <= 1e-3;
        });
        if (cbore && (cone || anyCoaxCone)) {
          flags.push(
            `thread_milling_ambiguous: ${measured} — a flat counterbore ` +
              `D${fmt(cbore.hole.dia)} and a countersink cone both open over ` +
              `the same hole, so the thread opening is ambiguous; no thread ` +
              `layer proposed (named, not guessed — hand tap the ` +
              `${spec.thread} thread after the CNC cut, or remodel with ` +
              `only the counterbore or only the countersink; opt out with ` +
              `config thread_milling.fly=false)`,
          );
          continue;
        }
        if (!cbore) {
          const nonCoax = holes.find((o) => {
            if (o === h || o.dia <= h.dia + 0.05) return false;
            const dist = Math.hypot(o.cx - h.cx, o.cy - h.cy);
            return dist > 0.05 && dist < o.dia / 2 &&
              (Math.abs(o.z0 - h.z1) <= 0.05 ||
                Math.abs(o.z1 - h.z0) <= 0.05);
          });
          if (nonCoax) {
            flags.push(
              `thread_milling_ambiguous: ${measured} — a wider opening ` +
                `D${fmt(nonCoax.dia)} at (${fmt(nonCoax.cx)},${fmt(nonCoax.cy)}) ` +
                `overlaps the hole axis non-coaxially (merged opening), so ` +
                `coaxiality of the counterbore over the thread cannot be ` +
                `proven from the solid; no thread layer proposed (named, ` +
                `not guessed — remodel the counterbore coaxial with the ` +
                `hole or hand tap the ${spec.thread} thread after the CNC ` +
                `cut; opt out with config thread_milling.fly=false)`,
            );
            continue;
          }
        }
        let cboreDia = 0;
        let cboreDepth = 0;
        let cboreFloorZ = 0;
        if (cbore) {
          cboreDia = cbore.hole.dia;
          cboreFloorZ = cbore.edge === "bottom"
            ? cbore.hole.z1 : cbore.hole.z0;
          cboreDepth = cbore.edge === "top"
            ? zmax - cbore.hole.z0
            : cbore.edge === "bottom"
              ? cbore.hole.z1 - zmin
              : cbore.hole.z1 - cbore.hole.z0;
          if (cboreDia < spec.major_dia_mm + 1 - 0.01) {
            notFlown(measured,
              `flat counterbore D${fmt(cboreDia)} depth ${fmt(cboreDepth)} mm ` +
                `over the hole does not clear the ${spec.thread} major ` +
                `D${fmt(spec.major_dia_mm)} plus 1 mm — the thread mill ` +
                `cannot enter through the counterbore and orbit the groove ` +
                `without cutting the counterbore wall; enlarge the ` +
                `counterbore past D${fmt(spec.major_dia_mm + 1)} or hand tap`);
            continue;
          }
        }
        // Hole kind/depth + opening-face ownership. A
        // blind hole under a countersink cone censuses
        // internal/blind from the far face (its cylinder
        // stops at the cone narrow end); with the cone
        // measured, the cone's face owns the thread. A
        // blind_bottom hole opens on the bottom face. A
        // plain thru/blind_top hole is a top thread.
        let holeKind: "thru" | "blind" | null = null;
        let holeDepth = 0;
        let edge: "top" | "bottom" | "pocket_floor" | "bottom_pocket_floor" = "top";
        // Pocket-floor ownership (v428pocketfloorthread)
        // is checked before blind_bottom: a hole from the
        // pocket floor to the bottom face censuses
        // blind_bottom at this point (the drill fixup runs
        // later), but its measured opening is the pocket
        // floor — never bottom-owned, never side-B.
        const pocketFloor = cbore
          ? cbore.edge === "pocket_floor"
            ? pocketAt(cbore.hole.z1)
            : undefined
          : coneEdge === "pocket_floor"
            ? pocketAt((cone!.z1 ?? cone!.face.bbox.zmax))
            : coneEdge === null && h.z1 < zmax - 0.05 &&
                h.z1 > zmin + 0.05 &&
                (h.kind === "internal" || h.kind === "blind_bottom")
              ? pocketAt(h.z1)
              : undefined;
        // Bottom pocket-floor ownership
        // (v428bottompocketthread) is checked before
        // blind_top/thru: a hole from the bottom pocket
        // floor to the top face censuses blind_top at
        // this point, but its measured opening is the
        // bottom pocket floor — never top-owned.
        const bottomPocketFloor = coneEdge === "bottom_pocket_floor"
          ? bottomPocketAt((cone!.z0 ?? cone!.face.bbox.zmin), h.cx, h.cy)
          : coneEdge === null && h.z0 > zmin + 0.05 &&
              h.z0 < zmax - 0.05 &&
              (h.kind === "internal" || h.kind === "blind_top")
            ? bottomPocketAt(h.z0, h.cx, h.cy)
            : undefined;
        if (pocketFloor && bottomPocketFloor) {
          flags.push(
            `thread_milling_ambiguous: ${measured} — the hole connects a top ` +
              `pocket floor Z ${fmt(pocketFloor.z)} and a bottom pocket floor ` +
              `Z ${fmt(bottomPocketFloor.floor_z_mm)}, so the thread opening ` +
              `face is ambiguous; no thread layer proposed (named, not ` +
              `guessed — hand tap the ${spec.thread} thread after the CNC cut; ` +
              `opt out with config thread_milling.fly=false)`,
          );
          continue;
        }
        // Counterbore on one face, pocket floor on the
        // other (composition): the counterbore claims the
        // opening, but the hole also opens in a measured
        // bottom pocket floor (top/pocket counterbore) or
        // a top pocket floor (bottom counterbore) — two
        // opening faces, ambiguous, never guessed. A
        // bottom-pocket-floor counterbore itself was named
        // above; this is the cross-face combination.
        const crossFacePocket = cbore && cbore.edge !== "pocket_floor"
          ? bottomPocketFloor
            ? `bottom pocket floor Z ${fmt(bottomPocketFloor.floor_z_mm)}`
            : cbore.edge === "bottom" && coneEdge === null &&
                h.z1 < zmax - 0.05 && h.z1 > zmin + 0.05 &&
                pocketAt(h.z1) !== undefined
              ? `top pocket floor Z ${fmt(pocketAt(h.z1)!.z)}`
              : null
          : null;
        if (crossFacePocket) {
          flags.push(
            `thread_milling_ambiguous: ${measured} — a flat counterbore ` +
              `D${fmt(cboreDia)} on the ${cbore!.edge} face and a ` +
              `${crossFacePocket} both open over the same hole, so the ` +
              `thread opening face is ambiguous; no thread layer proposed ` +
              `(named, not guessed — hand tap the ${spec.thread} thread ` +
              `after the CNC cut, or remodel with the counterbore on the ` +
              `threaded face only; opt out with config ` +
              `thread_milling.fly=false)`,
          );
          continue;
        }
        let pocketDepth = 0;
        let pocketWallClearance = 0;
        if (bottomPocketFloor) {
          edge = "bottom_pocket_floor";
          pocketDepth = bottomPocketFloor.floor_z_mm - zmin;
          holeDepth = h.z1 - bottomPocketFloor.floor_z_mm;
          holeKind = h.z1 >= zmax - 0.05 ? "thru" : "blind";
          pocketWallClearance = bottomPocketClearance(
            bottomPocketFloor, h.cx, h.cy,
            csTopDia > 0 ? csTopDia : h.dia,
          );
        } else if (pocketFloor) {
          edge = "pocket_floor";
          pocketDepth = zmax - pocketFloor.z;
          // Pocket counterbore: depths measure from the
          // counterbore floor below the pocket floor.
          holeDepth = (cbore ? cboreFloorZ : pocketFloor.z) - h.z0;
          holeKind = h.z0 <= zmin + 0.05 ? "thru" : "blind";
          // Wall/island clearance: axis to the pocket
          // boundary and to any island wire that is not
          // the hole's own opening (hole or cone wire).
          // Exact segment distance (a sampled poly chord
          // understates a round pocket's clearance).
          const segDist = (segs: ClassSeg[]): number => {
            let best = Infinity;
            const ptSeg = (ax: number, ay: number, bx: number, by: number) => {
              const dx = bx - ax, dy = by - ay;
              const t = dx * dx + dy * dy > 0
                ? Math.max(0, Math.min(1,
                    ((h.cx - ax) * dx + (h.cy - ay) * dy) / (dx * dx + dy * dy)))
                : 0;
              return Math.hypot(h.cx - (ax + t * dx), h.cy - (ay + t * dy));
            };
            for (const sg of segs) {
              if (sg.kind === "line") {
                best = Math.min(best, ptSeg(sg.p1.x, sg.p1.y, sg.p2.x, sg.p2.y));
              } else if (sg.kind === "circle") {
                best = Math.min(best,
                  Math.abs(Math.hypot(h.cx - sg.c.x, h.cy - sg.c.y) - sg.r));
              } else if (sg.kind === "arc") {
                const d = Math.hypot(h.cx - sg.c.x, h.cy - sg.c.y);
                const ang = ((Math.atan2(h.cy - sg.c.y, h.cx - sg.c.x) * 180) /
                  Math.PI % 360 + 360) % 360;
                const a0 = ((sg.a0 % 360) + 360) % 360;
                const sweep = ((sg.a1 - sg.a0) % 360 + 360) % 360;
                const rel = ((ang - a0) % 360 + 360) % 360;
                if (rel <= sweep || sweep === 0) {
                  best = Math.min(best, Math.abs(d - sg.r));
                } else {
                  for (const a of [sg.a0, sg.a1]) {
                    const rad = (a * Math.PI) / 180;
                    best = Math.min(best, Math.hypot(
                      h.cx - (sg.c.x + sg.r * Math.cos(rad)),
                      h.cy - (sg.c.y + sg.r * Math.sin(rad))));
                  }
                }
              } else {
                for (let i = 0; i + 1 < sg.pts.length; i++) {
                  best = Math.min(best, ptSeg(
                    sg.pts[i]!.x, sg.pts[i]!.y,
                    sg.pts[i + 1]!.x, sg.pts[i + 1]!.y));
                }
              }
            }
            return best;
          };
          pocketWallClearance = pocketFloor.segs.length
            ? segDist(pocketFloor.segs)
            : distToPolyBoundary(h.cx, h.cy, pocketFloor.poly);
          for (let ii = 0; ii < pocketFloor.innerPolys.length; ii++) {
            const ip = pocketFloor.innerPolys[ii]!;
            if (!ip.length) continue;
            const xs = ip.map((q) => q.x);
            const ys = ip.map((q) => q.y);
            const ownOpening =
              Math.abs((Math.min(...xs) + Math.max(...xs)) / 2 - h.cx) < 0.1 &&
              Math.abs((Math.min(...ys) + Math.max(...ys)) / 2 - h.cy) < 0.1 &&
              (Math.abs(Math.max(...xs) - Math.min(...xs) - h.dia) < 0.2 ||
                (csTopDia > 0 &&
                  Math.abs(Math.max(...xs) - Math.min(...xs) - csTopDia) < 0.2) ||
                (cboreDia > 0 &&
                  Math.abs(Math.max(...xs) - Math.min(...xs) - cboreDia) < 0.2));
            if (ownOpening) continue;
            pocketWallClearance = Math.min(
              pocketWallClearance,
              pointInPolygon(h.cx, h.cy, ip)
                ? 0
                : pocketFloor.inner[ii]?.length
                  ? segDist(pocketFloor.inner[ii]!)
                  : distToPolyBoundary(h.cx, h.cy, ip),
            );
          }
        } else if (cbore && cbore.edge === "bottom") {
          edge = "bottom";
          holeDepth = h.z1 - cboreFloorZ;
          holeKind = h.z1 >= zmax - 0.05 ? "thru" : "blind";
        } else if (cbore && cbore.edge === "top") {
          edge = "top";
          holeDepth = cboreFloorZ - h.z0;
          holeKind = h.z0 <= zmin + 0.05 ? "thru" : "blind";
        } else if (coneEdge === "bottom") {
          edge = "bottom";
          holeDepth = h.z1 - zmin;
          holeKind = h.z1 >= zmax - 0.05 ? "thru" : "blind";
        } else if (h.kind === "blind_bottom") {
          edge = "bottom";
          holeKind = "blind";
          holeDepth = h.z1 - zmin;
        } else if (h.kind === "thru") {
          holeKind = "thru";
          holeDepth = thickness;
        } else if (h.kind === "blind_top" ||
            (cone && h.kind === "internal" && h.z0 > zmin + 0.05)) {
          holeKind = "blind";
          holeDepth = zmax - h.z0;
        }
        if (holeKind === null) {
          notFlown(measured,
            `the hole opens on an intermediate face (pocket floor / internal, ` +
              `Z ${fmt(h.z0)}..${fmt(h.z1)}) — pocket-floor ambiguity: the thread ` +
              `opening is not a measured top, bottom, or top/bottom pocket-floor face, ` +
              `so it is not flown from either setup; remodel the opening onto a ` +
              `measured pocket floor or the bottom face for side-B thread ` +
              `milling or hand tap after the CNC cut`);
          continue;
        }
        // Modeled helical thread / freeform face on the
        // hole wall: measured, never guessed — the solid
        // already carries thread form this pass would
        // re-cut blind.
        const freeform = nonprismInfo.find((info) =>
          info.kind === "freeform" &&
          h.cx >= info.face.bbox.xmin - 0.05 && h.cx <= info.face.bbox.xmax + 0.05 &&
          h.cy >= info.face.bbox.ymin - 0.05 && h.cy <= info.face.bbox.ymax + 0.05 &&
          info.face.bbox.zmax > h.z0 + 0.05 && info.face.bbox.zmin < h.z1 - 0.05);
        if (freeform) {
          flags.push(
            `thread_milling_ambiguous: ${measured} — a modeled freeform/helical face ` +
              `spans the hole wall (Z ${fmt(freeform.face.bbox.zmin)}..${fmt(freeform.face.bbox.zmax)}); ` +
              `the solid already carries thread form, measured not guessed — no thread ` +
              `layer proposed (named, not guessed; opt out with config thread_milling.fly=false)`,
          );
          continue;
        }
        if ((edge === "pocket_floor" || edge === "bottom_pocket_floor") &&
            pocketWallClearance < majorR + 0.5) {
          notFlown(measured,
            `${edge === "bottom_pocket_floor" ? "bottom " : ""}pocket wall clearance: the ${spec.thread} major disc R${fmt(majorR)} mm at ` +
              `(${fmt(h.cx)},${fmt(h.cy)}) crosses or crowds the pocket wall/island ` +
              `(clearance ${fmt(pocketWallClearance)} mm, need ${fmt(majorR + 0.5)} mm) — ` +
              `move the hole away from the pocket wall, enlarge the pocket, or hand tap`);
          continue;
        }
        if (edge === "bottom_pocket_floor" && pockets.some(
            (pk) =>
              !pk.suppressed && pk.poly.length &&
              pk.z > bottomPocketFloor!.floor_z_mm + 0.05 &&
              pk.z < h.z1 - 0.05 &&
              (pointInPolygon(h.cx, h.cy, pk.poly) ||
                distToPolyBoundary(h.cx, h.cy, pk.poly) < majorR))) {
          notFlown(measured,
            `bottom pocket wall clearance: a top pocket cut into the thread depth band ` +
              `above the bottom pocket floor overlaps the ${spec.thread} major disc — the ` +
              `groove would break into that pocket; move the hole or hand tap`);
          continue;
        }
        if (edge === "pocket_floor" && pockets.some(
            (pk) =>
              pk !== pocketFloor && !pk.suppressed && pk.poly.length &&
              pk.z < pocketFloor!.z - 0.05 && pk.z > h.z0 + 0.05 &&
              (pointInPolygon(h.cx, h.cy, pk.poly) ||
                distToPolyBoundary(h.cx, h.cy, pk.poly) < majorR))) {
          notFlown(measured,
            `pocket wall clearance: another pocket cut into the thread depth band ` +
              `below the pocket floor overlaps the ${spec.thread} major disc — the ` +
              `groove would break into that pocket; move the hole or hand tap`);
          continue;
        }
        if (profilePoly.length &&
            (!pointInPolygon(h.cx, h.cy, profilePoly) ||
              distToPolyBoundary(h.cx, h.cy, profilePoly) < majorR + 0.5)) {
          notFlown(measured,
            `profile-edge clearance: the ${spec.thread} major disc R${fmt(majorR)} mm at ` +
              `(${fmt(h.cx)},${fmt(h.cy)}) crosses or crowds the profile outline ` +
              `(clearance ${fmt(distToPolyBoundary(h.cx, h.cy, profilePoly))} mm, need ` +
              `${fmt(majorR + 0.5)} mm) — move the hole inward or hand tap`);
          continue;
        }
        const neighbour = holes.find((o) =>
          o !== h &&
          Math.hypot(o.cx - h.cx, o.cy - h.cy) > 0.05 &&
          Math.hypot(o.cx - h.cx, o.cy - h.cy) < majorR + o.dia / 2 + 0.5);
        if (neighbour) {
          notFlown(measured,
            `neighbour hole D${fmt(neighbour.dia)} at (${fmt(neighbour.cx)},${fmt(neighbour.cy)}) ` +
              `stands inside the ${spec.thread} major disc clearance — move the holes apart or hand tap`);
          continue;
        }
        const available = holeDepth - startDepth;
        const depth = flyCfg.thread_depth_mm ??
          (holeKind === "thru" ? available : available - spec.pitch_mm - 0.5);
        if (depth < 2 * spec.pitch_mm) {
          notFlown(measured,
            `shallow hole: thread depth ${fmt(depth)} mm is below two pitches ` +
              `(${fmt(2 * spec.pitch_mm)} mm) for ${spec.thread} in a ${fmt(holeDepth)} mm ` +
              `${holeKind} hole — deepen the hole or hand tap`);
          continue;
        }
        if (holeKind === "thru" && depth > available + 0.01) {
          notFlown(measured,
            `named thread depth ${fmt(depth)} mm exceeds the through hole depth ` +
              `${fmt(available)} mm from the thread top — name a depth within the part`);
          continue;
        }
        if (holeKind === "blind" &&
            startDepth + depth + spec.pitch_mm > holeDepth - 0.1) {
          notFlown(measured,
            `blind hole without clearance: thread depth ${fmt(depth)} mm plus one pitch ` +
              `runout reaches ${fmt(startDepth + depth + spec.pitch_mm)} mm, past the blind ` +
              `floor clearance at ${fmt(holeDepth - 0.1)} mm (hole depth ${fmt(holeDepth)} mm) — ` +
              `name a shallower thread_depth_mm, deepen the hole, or hand tap`);
          continue;
        }
        // Recorded thread mill only: config first, else
        // the crib — one selection rule, never invented.
        const needReach = pocketDepth + cboreDepth + startDepth + depth + spec.pitch_mm;
        let tool: { dia: number; pitch: number; reach: number; source: string } | null = null;
        let toolWhy: string | null = null;
        if (typeof flyCfg.tool_dia_mm === "number" &&
            typeof flyCfg.tool_pitch_mm === "number" &&
            typeof flyCfg.tool_reach_mm === "number") {
          const t = {
            dia: flyCfg.tool_dia_mm, pitch: flyCfg.tool_pitch_mm,
            reach: flyCfg.tool_reach_mm, source: "config",
          };
          if (Math.abs(t.pitch - spec.pitch_mm) > 0.01) {
            toolWhy =
              `config thread mill pitch ${fmt(t.pitch)} mm does not match the ` +
              `${spec.thread} pitch ${fmt(spec.pitch_mm)} mm — name a ` +
              `${fmt(spec.pitch_mm)} mm pitch thread mill in config ` +
              `thread_milling.tool_* or the tool crib`;
          } else if (t.dia >= h.dia || t.dia >= spec.major_dia_mm) {
            toolWhy =
              `config thread mill dia ${fmt(t.dia)} mm cannot enter the D${fmt(h.dia)} ` +
              `hole / orbit inside the D${fmt(spec.major_dia_mm)} major — name a ` +
              `smaller-diameter thread mill`;
          } else if (t.reach < needReach) {
            toolWhy =
              `config thread mill reach ${fmt(t.reach)} mm does not cover the envelope ` +
              `bottom ${fmt(needReach)} mm from the ${edge === "bottom" || edge === "bottom_pocket_floor" ? "bottom" : "top"} face` +
              `${cbore ? ` (counterbore depth ${fmt(cboreDepth)} mm${edge === "pocket_floor" ? ` below the pocket floor, pocket depth ${fmt(pocketDepth)} mm` : ""} plus the thread envelope ${edge === "bottom" ? "above" : "below"} the counterbore floor — the holder stands at the ${edge === "pocket_floor" ? "pocket rim" : `${edge} face`})` : edge === "pocket_floor" ? ` (pocket depth ${fmt(pocketDepth)} mm plus the thread envelope below the pocket floor — the holder stands at the pocket rim)` : edge === "bottom_pocket_floor" ? ` (pocket depth ${fmt(pocketDepth)} mm plus the thread envelope above the bottom pocket floor — the holder stands at the pocket rim in the flip)` : ` (${edge} opening face)`} — name a longer-reach ` +
              `thread mill`;
          } else {
            tool = t;
          }
        } else {
          const cribTools = (opts.toolCrib?.tools ?? [])
            .filter((t) => t.kind === "thread-mill" &&
              typeof t.pitch_mm === "number" && typeof t.reach_mm === "number");
          const fitting = cribTools
            .filter((t) =>
              Math.abs(t.pitch_mm! - spec.pitch_mm) <= 0.01 &&
              t.dia_mm < h.dia && t.dia_mm < spec.major_dia_mm &&
              t.reach_mm! >= needReach)
            .sort((a, b) => b.dia_mm - a.dia_mm);
          if (fitting.length) {
            const t = fitting[0]!;
            tool = {
              dia: t.dia_mm, pitch: t.pitch_mm!, reach: t.reach_mm!,
              source: `tool crib ${t.id}`,
            };
          } else if (cribTools.some((t) =>
              Math.abs(t.pitch_mm! - spec.pitch_mm) <= 0.01 &&
              t.dia_mm < h.dia && t.dia_mm < spec.major_dia_mm)) {
            toolWhy =
              `every crib thread mill matching the ${spec.thread} pitch has reach ` +
              `below the envelope bottom ${fmt(needReach)} mm — record a longer-reach ` +
              `thread mill in the crib or name one in config`;
          } else if (cribTools.some((t) =>
              Math.abs(t.pitch_mm! - spec.pitch_mm) <= 0.01)) {
            toolWhy =
              `every crib thread mill matching the ${spec.thread} pitch is too wide ` +
              `to enter the D${fmt(h.dia)} hole — record a smaller-diameter thread ` +
              `mill in the crib or name one in config`;
          } else if (cribTools.length) {
            toolWhy =
              `no thread mill in the tool crib matches the ${spec.thread} pitch ` +
              `${fmt(spec.pitch_mm)} mm (crib pitches ` +
              `${cribTools.map((t) => fmt(t.pitch_mm!)).join("/")}) — record a matching ` +
              `thread mill in the crib or name one in config thread_milling.tool_*`;
          } else {
            toolWhy =
              `no thread mill named in config and none in the tool crib — name one ` +
              `in config thread_milling.tool_dia_mm/tool_pitch_mm/tool_reach_mm or ` +
              `record a TM<dia>P${fmt(spec.pitch_mm)} thread mill in the tool crib ` +
              `(tool data is never invented)`;
          }
        }
        if (tool === null) {
          notFlown(measured, toolWhy ?? "no matching thread mill");
          continue;
        }
        const turns = (depth + 2 * spec.pitch_mm) / spec.pitch_mm;
        const record: ThreadMillingRecord = {
          thread: spec.thread,
          major_dia_mm: pyRound(spec.major_dia_mm, 3),
          pitch_mm: pyRound(spec.pitch_mm, 3),
          minor_dia_mm: pyRound(spec.minor_dia_mm, 3),
          hole_dia_mm: pyRound(h.dia, 3),
          hole_kind: holeKind,
          hole_depth_mm: pyRound(holeDepth, 3),
          start_depth_mm: pyRound(startDepth, 3),
          thread_depth_mm: pyRound(depth, 3),
          turns: pyRound(turns, 3),
          tool_dia_mm: pyRound(tool.dia, 3),
          tool_pitch_mm: pyRound(tool.pitch, 3),
          tool_reach_mm: pyRound(tool.reach, 3),
          tool_source: tool.source,
          ...(cone
            ? {
                countersink_top_dia_mm: pyRound(csTopDia, 3),
                countersink_depth_mm: pyRound(csDepth, 3),
              }
            : {}),
          ...(edge === "bottom"
            ? {
                edge: "bottom" as const,
                handedness: "right" as const,
                opening_z_mm: pyRound(cbore ? cboreFloorZ : zmin, 3),
              }
            : edge === "pocket_floor" || edge === "bottom_pocket_floor"
              ? {
                  edge,
                  handedness: "right" as const,
                  opening_z_mm: pyRound(
                    cbore ? cboreFloorZ
                      : edge === "pocket_floor"
                        ? pocketFloor!.z
                        : bottomPocketFloor!.floor_z_mm, 3),
                  pocket_depth_mm: pyRound(pocketDepth, 3),
                  pocket_wall_clearance_mm: pyRound(pocketWallClearance, 3),
                }
              : cbore
                ? {
                    handedness: "right" as const,
                    opening_z_mm: pyRound(cboreFloorZ, 3),
                  }
                : {}),
          ...(cbore
            ? {
                counterbore_dia_mm: pyRound(cboreDia, 3),
                counterbore_depth_mm: pyRound(cboreDepth, 3),
              }
            : {}),
        };
        const layerStartDepth = pocketDepth + cboreDepth + startDepth;
        const counterboreDrillLayer = cbore
          ? edge === "pocket_floor"
            ? `DRILL_D${fmt(cboreDia)}_D${fmt(cboreDepth)}_START${fmt(pocketDepth)}`
            : edge === "top"
              ? `DRILL_D${fmt(cboreDia)}_D${fmt(cboreDepth)}`
              : undefined
          : undefined;
        const layerName =
          `THREAD_${edge === "bottom" ? "SIDE_B_" : edge === "bottom_pocket_floor" ? "SIDE_B_POCKET_" : edge === "pocket_floor" ? "POCKET_" : ""}${cbore ? "CBORE_" : ""}` +
          `${spec.thread.toUpperCase().replace("×", "X")}_` +
          `${holeKind === "thru" ? "THRU" : `BLIND${fmt(holeDepth)}`}_` +
          `D${fmt(depth)}${layerStartDepth > 0.001 ? `_START${fmt(layerStartDepth)}` : ""}`;
        // Flown pocket-floor cone hole correction (like
        // the flown countersink): the hole under the cone
        // opens in the pocket floor through the cone, not
        // on the bottom/intermediate face — re-census it
        // as an internal drill from that floor so it
        // drills after the pocket. Only on the flown path.
        if (edge === "pocket_floor" && cone &&
            Math.abs(h.z1 - (cone.z0 ?? cone.face.bbox.zmin)) <= 0.05) {
          h.kind = "internal";
          h.z1 = pocketFloor!.z;
        }
        // Flown bottom pocket-floor cone blind hole
        // correction (like the flown countersink): the
        // hole above the cone opens in the bottom pocket
        // floor through the cone — re-census it as a
        // side-B drill from that floor. Thru keeps its
        // top drill. Only on the flown path.
        if (edge === "bottom_pocket_floor" && cone &&
            holeKind === "blind" &&
            Math.abs(h.z0 - (cone.z1 ?? cone.face.bbox.zmax)) <= 0.05) {
          h.kind = "internal";
          h.z0 = bottomPocketFloor!.floor_z_mm;
        }
        threadDetections.push({
          cx: h.cx, cy: h.cy, record, layerName, edge,
          openingZMm: cbore ? cboreFloorZ
            : edge === "bottom" ? zmin
              : edge === "pocket_floor" ? pocketFloor!.z
                : edge === "bottom_pocket_floor"
                  ? bottomPocketFloor!.floor_z_mm : zmax,
          layerStartDepthMm: layerStartDepth,
          ...(edge === "pocket_floor"
            ? { dependsOn: pocketLayerName(pocketFloor!) }
            : counterboreDrillLayer
              ? { dependsOn: counterboreDrillLayer }
              : {}),
          ...(counterboreDrillLayer
            ? { counterboreDrillLayer }
            : {}),
        });
        flags.push(
          `thread_milling_detected: ${spec.thread} internal thread in ${holeKind} hole ` +
            `D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)})` +
            `${cbore ? ` under a ${edge === "bottom" ? "bottom " : edge === "pocket_floor" ? "pocket-floor " : ""}counterbore D${fmt(cboreDia)} depth ${fmt(cboreDepth)} mm (counterbore floor Z ${fmt(cboreFloorZ)}${edge === "pocket_floor" ? `, pocket depth ${fmt(pocketDepth)} mm, pocket wall clearance ${fmt(pocketWallClearance)} mm` : ""}, counterbore drills on its own layer, never double-flown)` : edge === "bottom" ? " opening on the bottom face" : edge === "pocket_floor" ? ` opening in the pocket floor Z ${fmt(pocketFloor!.z)} (pocket depth ${fmt(pocketDepth)} mm, pocket wall clearance ${fmt(pocketWallClearance)} mm)` : edge === "bottom_pocket_floor" ? ` opening in the bottom pocket floor Z ${fmt(bottomPocketFloor!.floor_z_mm)} (pocket depth ${fmt(pocketDepth)} mm from the bottom face, pocket wall clearance ${fmt(pocketWallClearance)} mm)` : ""}, thread depth ${fmt(depth)} mm` +
            `${startDepth > 0.001 ? ` from start depth ${fmt(startDepth)} mm ${edge === "bottom" || edge === "bottom_pocket_floor" ? "above" : "below"} the ${edge === "pocket_floor" ? "pocket-floor" : edge === "bottom_pocket_floor" ? "bottom pocket-floor" : edge} countersink cone (cone opening D${fmt(csTopDia)} depth ${fmt(csDepth)} mm flies on its own layer, never double-flown)` : ""} — ` +
            `${layerName} layer proposed with thread mill dia ${fmt(tool.dia)} mm pitch ` +
            `${fmt(tool.pitch)} mm reach ${fmt(tool.reach)} mm from ${tool.source}, ` +
            `${fmt(turns)} helical turns ` +
            (edge === "bottom" || edge === "bottom_pocket_floor"
              ? `right-hand in the side-B flip setup after the side-B ` +
                `${cbore ? "counterbore drill and drill/countersink " : `pocket/drill${cone ? "/countersink" : ""} `}` +
                `and before the side-B profile ` +
                `(without a ready flip setup with flown side-B work ` +
                `it is named not flown at plan) `
              : edge === "pocket_floor"
                ? `right-hand after the pocket clearing${cbore ? ", the counterbore drill" : ""} and the drill from the ${cbore ? "counterbore" : "pocket"} floor` +
                  `${cone ? " and the pocket-floor countersink" : ""}, before the profile `
                : cbore
                  ? `right-hand after the counterbore drill and the drill from the counterbore floor, before the profile `
                  : `after the drill and before the profile `) +
            `(opt out with config thread_milling.fly=false)`,
        );
      }
    }
  }

  // ---- through-cut helpers (shared by top and bottom scans)
  const onHoleCircle = (x: number, y: number): boolean => {
    for (const h of holes) {
      if (Math.abs(Math.hypot(x - h.cx, y - h.cy) - h.dia / 2) < 0.5) return true;
    }
    return false;
  };
  const farOutsideFrac = (poly: Pt[], pocketPoly: Pt[]): number => {
    if (!poly.length || !pocketPoly.length) return 0;
    let far = 0;
    for (const [x, y] of poly.map((p) => [p.x, p.y] as [number, number])) {
      if (!pointInPolygon(x, y, pocketPoly) && distToPolyBoundary(x, y, pocketPoly) > 2.0 && !onHoleCircle(x, y)) {
        far += 1;
      }
    }
    return far / poly.length;
  };
  const maxFarDist = (poly: Pt[], pocketPoly: Pt[]): number => {
    if (!poly.length || !pocketPoly.length) return 0;
    let best = 0;
    for (const p of poly) {
      if (!pointInPolygon(p.x, p.y, pocketPoly) && !onHoleCircle(p.x, p.y)) {
        best = Math.max(best, distToPolyBoundary(p.x, p.y, pocketPoly));
      }
    }
    return best;
  };
  const explainedByPocket = (poly: Pt[]): { explained: boolean; pocket: PocketRec | null; farFrac: number } => {
    for (const p of pockets) {
      if (!p.poly.length) continue;
      let inside = 0;
      for (const pt of poly) if (pointInPolygon(pt.x, pt.y, p.poly)) inside += 1;
      if (inside >= poly.length / 2) {
        return { explained: true, pocket: p, farFrac: farOutsideFrac(poly, p.poly) };
      }
      const c = p.face.center;
      if (pointInPolygon(c.x, c.y, poly)) {
        return { explained: true, pocket: p, farFrac: farOutsideFrac(poly, p.poly) };
      }
    }
    return { explained: false, pocket: null, farFrac: 0 };
  };
  const sameBbox = (polyA: Pt[], polyB: Pt[], tolMm = 0.05): boolean => {
    if (!polyA.length || !polyB.length) return false;
    const ax = polyA.map((p) => p.x);
    const ay = polyA.map((p) => p.y);
    const bx = polyB.map((p) => p.x);
    const by = polyB.map((p) => p.y);
    return (
      Math.abs(Math.min(...ax) - Math.min(...bx)) < tolMm &&
      Math.abs(Math.max(...ax) - Math.max(...bx)) < tolMm &&
      Math.abs(Math.min(...ay) - Math.min(...by)) < tolMm &&
      Math.abs(Math.max(...ay) - Math.max(...by)) < tolMm
    );
  };

  // Through cuts: top inner wires not explained by a pocket or hole.
  const throughCuts: { segs: ClassSeg[]; poly: Pt[]; source: "top" | "bottom" }[] = [];
  const mergedCandidates: { poly: Pt[]; pocket: PocketRec; farFrac: number; recovered: boolean }[] = [];
  for (const w of topInner) {
    const circ = wireIsSingleCircle(kernel, w);
    if (circ) {
      if (holes.some((h) => Math.abs(h.cx - circ.cx) < 0.05 && Math.abs(h.cy - circ.cy) < 0.05)) {
        continue;
      }
    }
    const poly = wireSamplePoints(kernel, w);
    if (!poly.length) continue;
    // Engraving opening (v428engraving): a top inner
    // wire lying wholly within a flown groove's width
    // of its centreline(s) is the groove opening, not
    // a through slot — consumed by the ENGRAVING layer.
    if (engravingDetections.length && poly.every((q) =>
      engravingDetections.some((det) =>
        det.record.face === "top" &&
        det.record.strokes.some((stroke) =>
          engravingStrokeDistanceMm(stroke, q.x, q.y) <=
            det.record.width_mm / 2 + 0.06)))) {
      continue;
    }
    const { explained, pocket, farFrac } = explainedByPocket(poly);
    if (explained) {
      if (
        pocket !== null &&
        !vcarveDetectedPockets.has(pocket) &&
        farFrac > 0.05 &&
        farFrac < 0.95 &&
        maxFarDist(poly, pocket.poly) > 3.0
      ) {
        mergedCandidates.push({ poly, pocket, farFrac, recovered: false });
      }
    } else {
      throughCuts.push({ segs: wireSegments(kernel, w), poly, source: "top" });
    }
  }
  // Bottom-face recovery (BRA-9): a through feature whose top
  // opening merged with a pocket's opening still has a clean,
  // unmerged outline on the bottom face.
  const bottomInner = bottomFaces.flatMap((f) => f.inners);
  for (const w of bottomInner) {
    const circ = wireIsSingleCircle(kernel, w);
    if (circ) {
      if (holes.some((h) => Math.abs(h.cx - circ.cx) < 0.05 && Math.abs(h.cy - circ.cy) < 0.05)) {
        continue;
      }
    }
    const poly = wireSamplePoints(kernel, w);
    if (!poly.length) continue;
    // Bottom engraving opening (v428bottomengraving):
    // a bottom inner wire wholly within a flown bottom
    // groove's band is the groove opening, never a
    // recovered through cut.
    if (engravingDetections.length && poly.every((q) =>
      engravingDetections.some((det) =>
        det.record.face === "bottom" &&
        det.record.strokes.some((stroke) =>
          engravingStrokeDistanceMm(stroke, q.x, q.y) <=
            det.record.width_mm / 2 + 0.06)))) {
      continue;
    }
    if (throughCuts.some((tc) => sameBbox(poly, tc.poly))) continue;
    for (let i = 0; i < mergedCandidates.length; i++) {
      const cand = mergedCandidates[i]!;
      if (cand.pocket === null) continue;
      if (farOutsideFrac(poly, cand.pocket.poly) > 0.05) {
        throughCuts.push({ segs: wireSegments(kernel, w), poly, source: "bottom" });
        cand.recovered = true;
        break;
      }
    }
  }
  for (const cand of mergedCandidates) {
    if (cand.recovered) {
      flags.push(
        "THROUGH FEATURE MERGED WITH POCKET on top face — recovered from bottom face as THROUGH_CUT (verify the outline in VCarve)",
      );
    } else {
      flags.push(
        `THROUGH FEATURE MERGED WITH POCKET: top opening is partly a pocket (${fmtPct(cand.farFrac)} of its outline is >2 mm outside the pocket) and partly a through opening — the through part is NOT in the DXF, add it manually in VCarve`,
      );
    }
  }

  // ---- B13: the measured profile of a BSpline/Bezier freeform face.
  // A roundover's profile is a circular arc; a vertical wall's is a
  // straight line; anything else is unmeasured, never guessed.
  // fitCircle3D is the Kasa algebraic fit over 3D points (the points'
  // best-fit plane supplies the 2D frame): null when the points are
  // collinear / the system is singular (a straight wall).
  const fitCircle3D = (
    pts: Vec3[],
  ): { radius: number; rms: number; maxErr: number } | null => {
    const n = pts.length;
    if (n < 5) return null;
    const c = pts.reduce(
      (a, p) => ({ x: a.x + p.x / n, y: a.y + p.y / n, z: a.z + p.z / n }),
      { x: 0, y: 0, z: 0 },
    );
    // Newell normal of the point polygon = the fit plane's normal.
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      nx += (a.y - b.y) * (a.z + b.z);
      ny += (a.z - b.z) * (a.x + b.x);
      nz += (a.x - b.x) * (a.y + b.y);
    }
    const nn = Math.hypot(nx, ny, nz);
    if (nn < 1e-12) return null;
    const u: Vec3 = { x: nx / nn, y: ny / nn, z: nz / nn };
    const ref: Vec3 = Math.abs(u.z) < 0.9 ? { x: 0, y: 0, z: 1 } : { x: 1, y: 0, z: 0 };
    const e1: Vec3 = {
      x: u.y * ref.z - u.z * ref.y,
      y: u.z * ref.x - u.x * ref.z,
      z: u.x * ref.y - u.y * ref.x,
    };
    const e1n = Math.hypot(e1.x, e1.y, e1.z);
    if (e1n < 1e-12) return null;
    e1.x /= e1n;
    e1.y /= e1n;
    e1.z /= e1n;
    const e2: Vec3 = {
      x: u.y * e1.z - u.z * e1.y,
      y: u.z * e1.x - u.x * e1.z,
      z: u.x * e1.y - u.y * e1.x,
    };
    const xy = pts.map((p) => {
      const d = { x: p.x - c.x, y: p.y - c.y, z: p.z - c.z };
      return [d.x * e1.x + d.y * e1.y + d.z * e1.z, d.x * e2.x + d.y * e2.y + d.z * e2.z] as const;
    });
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    let sxz = 0;
    let syz = 0;
    let sz = 0;
    for (const [x, y] of xy) {
      const z = x * x + y * y;
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
      sxz += x * z;
      syz += y * z;
      sz += z;
    }
    const A = [
      [sxx, sxy, sx],
      [sxy, syy, sy],
      [sx, sy, n],
    ];
    const B = [sxz, syz, sz];
    const det3 = (M: number[][]): number =>
      M[0]![0]! * (M[1]![1]! * M[2]![2]! - M[1]![2]! * M[2]![1]!) -
      M[0]![1]! * (M[1]![0]! * M[2]![2]! - M[1]![2]! * M[2]![0]!) +
      M[0]![2]! * (M[1]![0]! * M[2]![1]! - M[1]![1]! * M[2]![0]!);
    const det = det3(A);
    if (Math.abs(det) < 1e-12) return null;
    const repl = (j: number): number => {
      const M = A.map((r) => [...r]);
      for (let k = 0; k < 3; k++) M[k]![j] = B[k]!;
      return det3(M);
    };
    const a = repl(0) / det;
    const b = repl(1) / det;
    const cc = repl(2) / det;
    const cx = a / 2;
    const cy = b / 2;
    const radius = Math.sqrt(Math.max(0, cc + cx * cx + cy * cy));
    let se = 0;
    let maxErr = 0;
    for (const [x, y] of xy) {
      const e = Math.abs(Math.hypot(x - cx, y - cy) - radius);
      se += e * e;
      maxErr = Math.max(maxErr, e);
    }
    return { radius, rms: Math.sqrt(se / n), maxErr };
  };
  // Max perpendicular deviation of points from their end-to-end chord
  // (the straightness test: a vertical wall's profile is a straight line).
  const chordDeviation = (pts: Vec3[]): number => {
    if (pts.length < 2) return 0;
    const a = pts[0]!;
    const b = pts[pts.length - 1]!;
    const ab = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const L = Math.hypot(ab.x, ab.y, ab.z);
    if (L < 1e-12) return 0;
    let m = 0;
    for (const p of pts) {
      const ap = { x: p.x - a.x, y: p.y - a.y, z: p.z - a.z };
      const cr = {
        x: ap.y * ab.z - ap.z * ab.y,
        y: ap.z * ab.x - ap.x * ab.z,
        z: ap.x * ab.y - ap.y * ab.x,
      };
      m = Math.max(m, Math.hypot(cr.x, cr.y, cr.z) / L);
    }
    return m;
  };
  /** The measured profile of a BSpline/Bezier freeform face (B13):
   * - "roundover": the profile is a circular arc of the returned radius
   *   (clean fit: rms <= 0.01 AND the fitted radius is the band height
   *   within 5%), or a corner wrap of one (cornerWrap: the section is
   *   not a clean arc — the face turns a tight plan corner, so its
   *   iso-line / seam curves are space curves, not planar arcs — and the
   *   radius is the profile-band height, corroborated by a Z-spanning
   *   seam edge fitting within 25% of the band with rms <= 0.10).
   * - "wall": the profile is straight — a vertical wall, no radius.
   * - "unknown": neither, and no radius is named (never guessed).
   * SlingShot first-hand: straight-run roundovers fit R=5.000 rms 0.0000
   * at every station; corner wraps fit R 5.98–6.68 (iso-line) / 5.19–5.71
   * (seam) with rms <= 0.08 on a 5.000 mm band; walls are straight
   * (deviation 0.0000, arc length = Z span). */
  type BsplineProfile =
    | { kind: "roundover"; radius: number; cornerWrap: boolean }
    | { kind: "wall" }
    | { kind: "unknown" };
  const measureBsplineProfile = (face: FaceRec, zmin: number, zmax: number): BsplineProfile => {
    const uv = kernel.uvBounds(face.handle);
    const midU = (uv.uMin + uv.uMax) / 2;
    const midV = (uv.vMin + uv.vMax) / 2;
    const iso = (dir: "u" | "v"): Vec3[] => {
      const pts: Vec3[] = [];
      for (let i = 0; i <= 12; i++) {
        const t = i / 12;
        pts.push(
          kernel.surfacePoint(
            face.handle,
            dir === "u" ? uv.uMin + (uv.uMax - uv.uMin) * t : midU,
            dir === "v" ? uv.vMin + (uv.vMax - uv.vMin) * t : midV,
          ),
        );
      }
      return pts;
    };
    const zRange = (pts: Vec3[]): number =>
      pts.length ? Math.max(...pts.map((p) => p.z)) - Math.min(...pts.map((p) => p.z)) : 0;
    const isoU = iso("u");
    const isoV = iso("v");
    // The profile direction is the iso-direction with the large Z range;
    // the other runs along the edge at near-constant Z.
    const prof = zRange(isoU) >= zRange(isoV) ? isoU : isoV;
    if (zRange(prof) < 1.0) return { kind: "unknown" };
    const fit = fitCircle3D(prof);
    // Clean arc: the fit is near-exact AND the fitted radius is the band
    // height (a quarter-round's radius is its profile height). Both
    // guards matter: a corner wrap's oblique section can fit a circle
    // with rms 0.047 yet read R 5.98 on a 5.000 mm band — that reading
    // is the section, not the radius, and naming it would be false
    // precision. Clean faces fit R=5.000 rms 0.0000 on SlingShot.
    const zSpan0 = face.bbox.zmax - face.bbox.zmin;
    if (
      fit !== null &&
      fit.rms <= 0.01 &&
      fit.radius >= 0.5 &&
      fit.radius <= 500 &&
      Math.abs(fit.radius - zSpan0) / zSpan0 <= 0.05
    ) {
      return { kind: "roundover", radius: pyRound(fit.radius, 3), cornerWrap: false };
    }
    if (chordDeviation(prof) <= 0.02) return { kind: "wall" };
    // Corner wrap: the profile band height IS the roundover radius for a
    // quarter-round tangent to the flat face and the vertical wall — but
    // only when the band starts at the stock face and a Z-spanning seam
    // edge corroborates it (same order as the band, near-circular).
    const zSpan = face.bbox.zmax - face.bbox.zmin;
    const bandAtFace =
      Math.abs(face.bbox.zmin - zmin) < 0.05 || Math.abs(face.bbox.zmax - zmax) < 0.05;
    if (!bandAtFace || zSpan < 0.5 || zSpan > 50) return { kind: "unknown" };
    let bestSeam: { radius: number; rms: number } | null = null;
    for (const e of kernel.getSubShapes(face.handle, "edge")) {
      const { first, last } = kernel.curveParameters(e);
      const pts: Vec3[] = [];
      for (let i = 0; i <= 12; i++) {
        pts.push(kernel.curvePointAtParam(e, first + ((last - first) * i) / 12));
      }
      if (zRange(pts) < 0.9 * zSpan) continue;
      const f = fitCircle3D(pts);
      if (f !== null && (bestSeam === null || f.rms < bestSeam.rms)) bestSeam = f;
    }
    if (
      bestSeam !== null &&
      Math.abs(bestSeam.radius - zSpan) / zSpan <= 0.25 &&
      bestSeam.rms <= 0.1
    ) {
      return { kind: "roundover", radius: pyRound(zSpan, 3), cornerWrap: true };
    }
    return { kind: "unknown" };
  };

  // ---- modeled outer-edge roundover
  // (v428roundoverfly top, v428bottomedgesideb bottom):
  // opt-in only (config roundover.fly=true; default off
  // leaves every flag/layer byte-identical). A uniform
  // outer-edge fillet is a ring of quarter-round faces
  // at the edge face — horizontal-cylinder faces on
  // straight edges, torus faces on arc edges, sphere
  // faces at sharp corners — sharing one radius R,
  // z-band R, touching the solid bbox. Measured
  // against the edge face outer wire (the contour
  // source): wall = contour expanded by R validated
  // against the solid bbox, face-area coverage of the
  // contour ring (perimeter x quarter arc), face
  // centres inside the band. On detection the profile
  // is corrected to the wall outline (top+bottom
  // roundover leaves the silhouette inset R per side),
  // the top rebate pocket the band masquerades as
  // (corner-ledge floor patches at zmax-R) is
  // suppressed and bottom corner-ledge census pockets
  // consumed — whether or not it flies. It flies only
  // as ball-nose contour passes with a ball named in
  // config or recorded in the tool crib (never
  // invented, never a V-bit for a radius); otherwise
  // roundover_not_flown names the remedy and the
  // router-table post entry stands. A bottom roundover
  // emits a ROUNDOVER_SIDE_B layer flown only in a
  // ready flip setup. Pocket-top / hole-edge rings
  // are measured on the top-face inner wires below
  // (v428pocketholeroundover); non-uniform / partial /
  // BSpline fillets roundover_ambiguous, no layer
  // guessed.
  interface RoundoverDetection {
    edge: "top" | "bottom" | "pocket_top" | "hole" |
      "bottom_pocket_top" | "bottom_hole" | "pocket_floor" | "island_top" |
      "island_base";
    segs: ClassSeg[];
    poly: Pt[];
    radiusMm: number;
    route: "ball-nose" | "radius-bit";
    ballDiaMm: number;
    bitRadiusMm: number;
    bitDiaMm: number;
    radiusTolMm: number;
    routeChoice?: {
      ball_passes?: number;
      ball_est_seconds?: number;
      radius_bit_est_seconds?: number;
      prefer?: "radius-bit" | "ball-nose";
    };
    /** Tip depth below the edge face (layer cut depth). */
    depthMm: number;
    scallopMm: number;
    passes: number;
    stepoverMm: number;
    toolSource: string;
    layerName: string;
    /** Layer start depth (pocket_floor/island_top:
     * edge face below the part top); absent = 0. */
    startDepthMm?: number;
    /** Layer floor_z (pocket_floor: pocket floor;
     * island_top: wall tangent); absent = derived. */
    floorZMm?: number;
    /** Internal only: measured pocket/hole depth. */
    internalDepthMm?: number;
    clearanceMm?: number;
    through?: boolean;
    /** Partial internal span (v428partialinternal-
     * roundover): measured span flown exactly. */
    partial?: PartialRoundoverSpan;
    /** Internal only: containing pocket (post-plan
     * bull-nose annotation suppression when a flown
     * floor/island-base ball route owns the pocket). */
    pocketRef?: PocketRec;
  }
  const roundoverDetections: RoundoverDetection[] = [];
  const roundoverFaces = new Set<FaceRec>();
  if (opts.roundoverFly?.fly) {
    const flyCfg = opts.roundoverFly;
    const radiusTol = flyCfg.radius_tolerance_mm ?? 0.05;
    const scallopMm = flyCfg.scallop_mm ?? 0.01;
    const ambiguous = (why: string): void => {
      flags.push(
        `roundover_ambiguous: ${why}; no roundover layer proposed (named, not guessed; opt out with config roundover.fly=false)`,
      );
    };
    const notFlown = (measured: string, why: string): void => {
      flags.push(
        `roundover_not_flown: ${measured} — NOT FLOWN: ${why}; ` +
          `the roundover stays in the post-processing plan`,
      );
    };
    interface RoundCand {
      face: FaceRec;
      radius: number;
      label: string;
    }
    const touchesBbox = (f: FaceRec): boolean =>
      Math.abs(f.bbox.xmin - bb.xmin) < 0.06 ||
      Math.abs(f.bbox.xmax - bb.xmax) < 0.06 ||
      Math.abs(f.bbox.ymin - bb.ymin) < 0.06 ||
      Math.abs(f.bbox.ymax - bb.ymax) < 0.06;
    // Outer-edge quarter-round candidates at one edge,
    // plus BSpline faces measuring as a roundover there.
    const collectEdge = (
      edge: "top" | "bottom",
    ): { cands: RoundCand[]; bspline: { face: FaceRec; radius: number }[] } => {
      const cands: RoundCand[] = [];
      const bspline: { face: FaceRec; radius: number }[] = [];
      for (const info of nonprismInfo) {
        const f = info.face;
        if (engravingFaces.has(f)) continue;
        const atEdge = edge === "top"
          ? Math.abs(f.bbox.zmax - zmax) <= 0.06 && f.bbox.zmin > zmin + 0.05
          : Math.abs(f.bbox.zmin - zmin) <= 0.06 && f.bbox.zmax < zmax - 0.05;
        if (!atEdge || !touchesBbox(f)) continue;
        const zSpan = f.bbox.zmax - f.bbox.zmin;
        if (info.kind === "fillet" && typeof info.radius === "number") {
          const horizontalCyl =
            info.axis !== undefined && Math.abs(info.axis[2]!) <= 0.1;
          const torus = info.majorRadius !== undefined;
          if (
            (horizontalCyl || torus) &&
            Math.abs(zSpan - info.radius) <= Math.max(0.1, 0.1 * info.radius)
          ) {
            cands.push({
              face: f,
              radius: info.radius,
              label: torus ? "torus" : "cylinder",
            });
          }
        } else if (info.kind === "freeform") {
          const sd = kernel.surfaceData(f.handle);
          if (sd.kind === "sphere") {
            const centreZ = edge === "top" ? zmax - sd.radius : zmin + sd.radius;
            if (
              Math.abs(sd.location.z - centreZ) <= 0.1 &&
              Math.abs(zSpan - sd.radius) <= Math.max(0.1, 0.1 * sd.radius)
            ) {
              cands.push({ face: f, radius: sd.radius, label: "sphere corner" });
            }
          } else {
            const prof = measureBsplineProfile(f, zmin, zmax);
            if (prof.kind === "roundover") {
              bspline.push({ face: f, radius: prof.radius });
            }
          }
        }
      }
      return { cands, bspline };
    };
    const uniformRadius = (
      cands: RoundCand[],
      edge: "top" | "bottom",
    ): number | null => {
      const radii = cands.map((c) => c.radius);
      if (Math.max(...radii) - Math.min(...radii) > radiusTol) {
        const named = [...new Set(radii.map((r) => fmt(r)))].join("/");
        ambiguous(
          `non-uniform ${edge} outer-edge fillet radii R${named} mm ` +
            `(uniformity tolerance ${fmt(radiusTol)} mm) — one ball-nose contour family cannot fly differing radii`,
        );
        return null;
      }
      return radii.reduce((a, b) => a + b, 0) / radii.length;
    };
    // Ball selection: config-named first, else the
    // smallest ball-nose recorded in the crib (least
    // groove reach). Tool data is never invented.
    const selectBall = (): { dia: number; source: string } | null => {
      if (typeof flyCfg.ball_dia_mm === "number") {
        return { dia: flyCfg.ball_dia_mm, source: "config" };
      }
      const cribBalls = (opts.toolCrib?.tools ?? [])
        .filter((t) => t.kind === "ball-nose")
        .sort((x, y) => x.dia_mm - y.dia_mm);
      return cribBalls.length
        ? { dia: cribBalls[0]!.dia_mm, source: `tool crib ${cribBalls[0]!.id}` }
        : null;
    };

    // One edge's measurement (v428bottomedgesideb
    // decomposed the top rule): top and bottom share
    // every check — uniform radius, contour = the edge
    // face's outer wire, wall = contour expanded by R
    // validated against the solid bbox, face-area
    // coverage, centre offset — so there is no second
    // roundover rule to drift. A bottom roundover emits
    // a ROUNDOVER_SIDE_B layer plan synthesis flies only
    // in a ready flip setup, never from side A.
    const measureRoundEdge = (
      edge: "top" | "bottom",
      collected: ReturnType<typeof collectEdge>,
      edgeFaces: FaceRec[],
    ): void => {
      if (collected.bspline.length && collected.cands.length) {
        ambiguous(
          `${edge} outer edge mixes circular fillet faces with ${collected.bspline.length} BSpline/non-circular roundover face(s) ` +
            `(measured R${fmt(collected.bspline[0]!.radius)} mm) — the contour is not one circular arc family`,
        );
      } else if (collected.bspline.length) {
        if (edge === "bottom") {
          notFlown(
            `bottom outer-edge BSpline/non-circular roundover (measured R${fmt(collected.bspline[0]!.radius)} mm)`,
            `a bottom roundover is side-B work (flip + registration) or router-table post work — ` +
              `never flown from the top setup`,
          );
        } else {
          ambiguous(
            `${edge} outer edge is a BSpline/non-circular roundover (measured R${fmt(collected.bspline[0]!.radius)} mm, ` +
              `${collected.bspline.length} face(s)) — no circular contour to fly; router table or a 3D finish from an STL`,
          );
        }
      } else if (collected.cands.length) {
        const R = uniformRadius(collected.cands, edge);
        if (R !== null) {
          // Bottom corner-ledge patches at zmin+R are not
          // second-side pockets: consume their census
          // entries/flags (small corner footprints only).
          let ledgesConsumed = 0;
          if (edge === "bottom") {
            const ledges = bottomFeatures.filter(
              (bf) =>
                bf.type === "pocket" &&
                Math.abs(bf.depth_mm - R) <= 0.06 &&
                Math.abs(bf.floor_z_mm - (zmin + R)) <= 0.06 &&
                bf.footprint_mm[2] - bf.footprint_mm[0] <= R + 0.1 &&
                bf.footprint_mm[3] - bf.footprint_mm[1] <= R + 0.1,
            );
            for (const bf of ledges) {
              const fp = bf.footprint_mm;
              const prefix =
                `POCKET NOT FROM TOP (second-side pocket, cavity opens downward): ` +
                `footprint (${fmt(fp[0])},${fmt(fp[1])})..(${fmt(fp[2])},${fmt(fp[3])})`;
              for (let i = flags.length - 1; i >= 0; i--) {
                if (flags[i]!.startsWith(prefix)) flags.splice(i, 1);
              }
              bottomFeatures.splice(bottomFeatures.indexOf(bf), 1);
            }
            ledgesConsumed = ledges.length;
          }
          let why: string | null = null;
          if (!(R >= 0.2)) {
            why = `${edge} outer-edge fillet R${fmt(R)} mm is below the measurable 0.20 mm floor`;
          } else if (R >= thickness - 0.05) {
            why =
              `${edge} outer-edge fillet R${fmt(R)} mm over ${fmt(thickness)} mm thickness leaves no vertical wall band ` +
              `— a full-round/tapered edge, not a roundover a contour family flies`;
          } else if (edgeFaces.length !== 1) {
            why = `${edge} face is ${edgeFaces.length} faces, so the roundover ${edge} contour is not one outer wire`;
          }
          let edgeSegs: ClassSeg[] = [];
          let edgePoly: Pt[] = [];
          let wall: { segs: ClassSeg[]; poly: Pt[] } | null = null;
          if (why === null) {
            edgeSegs = wireSegments(kernel, edgeFaces[0]!.outer);
            edgePoly = wireSamplePoints(kernel, edgeFaces[0]!.outer);
            if (!edgeSegs.length || edgePoly.length < 3) {
              why = `${edge} face outer wire does not sample to a contour`;
            } else if (edgeSegs.some((sg) => sg.kind === "poly")) {
              why = `${edge} contour carries spline/poly segments the roundover offset cannot fly (non-circular fillet)`;
            } else {
              wall = expandPocketOutline(edgeSegs, edgePoly, R);
              if (wall === null) {
                why = `${edge} contour expanded by the fillet radius R${fmt(R)} mm does not form a wall outline`;
              } else {
                const wb = segsBbox(wall.segs);
                const bbArr = [bb.xmin, bb.ymin, bb.xmax, bb.ymax];
                const err = Math.max(...wb.map((v, i) => Math.abs(v - bbArr[i]!)));
                if (err > 0.15) {
                  why =
                    `${edge} contour expanded by R${fmt(R)} mm misses the wall footprint by ${fmt(err)} mm ` +
                    `(partial-edge roundover or another feature moves the outline)`;
                }
              }
            }
          }
          if (why === null) {
            // Coverage: the fillet faces must ring the
            // contour — area vs perimeter x quarter arc
            // (corner spheres add a few percent); a
            // partial-edge roundover reads far below.
            const expectArea = segsPerimeter(edgeSegs) * ((Math.PI / 2) * R);
            const faceArea = collected.cands.reduce((a, c) => a + c.face.area, 0);
            if (!(expectArea > 0) || faceArea < 0.7 * expectArea || faceArea > 1.4 * expectArea) {
              why =
                `fillet face area ${pyFormatFixed(faceArea, 0)} mm2 does not ring the ${edge} contour ` +
                `(perimeter x quarter arc ${pyFormatFixed(expectArea, 0)} mm2) — partial-edge roundover`;
            } else if (
              // Bbox centre, not face.center: a sphere
              // corner's UV-box centre point is not its
              // patch centre. Distance to the exact contour
              // segments, not the sampled poly (sampling
              // drops the corner point and overstates the
              // corner distance).
              collected.cands.some((c) => {
                const cx = (c.face.bbox.xmin + c.face.bbox.xmax) / 2;
                const cy = (c.face.bbox.ymin + c.face.bbox.ymax) / 2;
                let best = Infinity;
                for (const sg of edgeSegs) {
                  if (sg.kind === "line") {
                    const dx = sg.p2.x - sg.p1.x;
                    const dy = sg.p2.y - sg.p1.y;
                    const l2 = dx * dx + dy * dy;
                    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1,
                      ((cx - sg.p1.x) * dx + (cy - sg.p1.y) * dy) / l2));
                    best = Math.min(best, Math.hypot(
                      cx - (sg.p1.x + t * dx), cy - (sg.p1.y + t * dy)));
                  } else if (sg.kind === "arc" || sg.kind === "circle") {
                    best = Math.min(best,
                      Math.abs(Math.hypot(cx - sg.c.x, cy - sg.c.y) - sg.r));
                  }
                }
                return best > R + 0.35;
              })
            ) {
              why = `a fillet face centre does not sit inside the roundover band outside the ${edge} contour`;
            }
          }
          if (why !== null || wall === null) {
            ambiguous(why ?? `${edge} outer-edge roundover contour is not measurable`);
          } else {
            // Correct the profile to the wall outline
            // either way; stale silhouette flags and the
            // chamfer opt-in's fillet note are replaced by
            // the roundover flag below.
            const r3p = (q: Pt): Pt => ({ x: pyRound(q.x, 3) + 0, y: pyRound(q.y, 3) + 0 });
            profileSegs = wall.segs.map((sg) =>
              sg.kind === "line"
                ? { kind: "line" as const, p1: r3p(sg.p1), p2: r3p(sg.p2) }
                : sg.kind === "arc"
                  ? { ...sg, c: r3p(sg.c), r: pyRound(sg.r, 3) }
                  : sg.kind === "circle"
                    ? { ...sg, c: r3p(sg.c), r: pyRound(sg.r, 3) }
                    : sg,
            );
            profilePoly = wall.poly.map(r3p);
            profileSource =
              `wall outline (${edge} face outer wire expanded by roundover radius R${fmt(R)} mm)`;
            for (let i = flags.length - 1; i >= 0; i--) {
              if (
                flags[i]!.startsWith("SILHOUETTE UNION HAS") ||
                flags[i]!.startsWith("PROFILE OUTLINE DIFFERS") ||
                flags[i]!.startsWith("VERTICAL WALLS EXTEND") ||
                (edge === "top" &&
                  flags[i]!.startsWith("chamfer_ambiguous:") &&
                  flags[i]!.includes("fillet/roundover"))
              ) {
                flags.splice(i, 1);
              }
            }
            // Suppress the rebate pocket(s) the band
            // masquerades as: floor patches at zmax-R
            // whose centre lies outside the top contour
            // (corner ledges), never a real pocket floor
            // inside the contour.
            let rebatePockets = 0;
            for (const p of edge === "top" ? pockets : []) {
              if (p.suppressed) continue;
              if (Math.abs(p.z - (zmax - R)) > 0.06) continue;
              if (pointInPolygon(p.face.center.x, p.face.center.y, edgePoly)) continue;
              p.suppressed = true;
              rebatePockets++;
            }
            const measured =
              `${edge} outer-edge roundover R${fmt(R)} mm (${collected.cands.length} fillet face(s)), ` +
              `contour from the ${edge} face outer wire, profile corrected to the wall outline` +
              (rebatePockets
                ? `, ${rebatePockets} rebate pocket floor patch(es) at the roundover band suppressed (corner ledges, not a pocket)`
                : "") +
              (ledgesConsumed
                ? `, ${ledgesConsumed} corner-ledge census pocket(s) consumed (not second-side pockets)`
                : "");
            // Route selection (v428radiusbitroute): the
            // ball-nose scallop route (config ball first,
            // else smallest crib ball — least groove
            // reach) priced against the recorded
            // radius-bit form route (config bit first,
            // else smallest-dia matching crib bit) when
            // its radius matches R within radiusTol.
            // Tool data is never invented, a V-bit never
            // substituted. Both routes priced by cutting
            // length / feed (crib-recorded feed, else the
            // planner diameter formula); faster/cleaner
            // wins, an explicit roundover.prefer is
            // honoured and named, mismatch/no-bit falls
            // back decomposed — byte-identical flag when
            // no radius bit is recorded and no preference
            // is named.
            const feedFor = (dia: number, cribFeed?: number): number =>
              cribFeed ?? Math.min(30, Math.max(8, 5 * dia));
            const perim = segsPerimeter(edgeSegs);
            let ball: { dia: number; source: string; feed: number } | null = null;
            if (typeof flyCfg.ball_dia_mm === "number") {
              ball = { dia: flyCfg.ball_dia_mm, source: "config", feed: feedFor(flyCfg.ball_dia_mm) };
            } else {
              const cribBalls = (opts.toolCrib?.tools ?? [])
                .filter((t) => t.kind === "ball-nose")
                .sort((x, y) => x.dia_mm - y.dia_mm);
              if (cribBalls.length) {
                const b = cribBalls[0]!;
                ball = {
                  dia: b.dia_mm,
                  source: `tool crib ${b.id}`,
                  feed: feedFor(b.dia_mm, b.feeds?.feed_mm_s),
                };
              }
            }
            const ballPriced = ball ? roundoverPassCount(R, ball.dia, scallopMm) : null;
            const ballOk = ball !== null && ballPriced !== null && ballPriced.passes <= 361;
            const ballEst = ballOk
              ? (ballPriced!.passes *
                  (perim + 2 * Math.PI * ((R + ball!.dia / 2) * 2 / Math.PI))) / ball!.feed
              : null;
            const ballWhy = ball === null
              ? `no ball-nose named in config and none in the tool crib — name one in config ` +
                `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
                `a V-bit cannot fly a radius)`
              : !ballOk
                ? `scallop target ${fmt(scallopMm)} mm prices ${ballPriced?.passes ?? "an unusable number of"} passes ` +
                  `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`
                : null;
            // Radius-bit candidate: config-named first
            // (mismatch named, crib not silently
            // substituted — the selectVBit rule), else
            // crib matching smallest dia, else nearest
            // recorded for the mismatch naming.
            interface BitCand {
              radius: number; dia: number; source: string; feed: number;
            }
            let bit: BitCand | null = null;
            let bitRecorded: BitCand | null = null;
            if (
              typeof flyCfg.radius_bit_radius_mm === "number" &&
              typeof flyCfg.radius_bit_dia_mm === "number"
            ) {
              bitRecorded = {
                radius: flyCfg.radius_bit_radius_mm,
                dia: flyCfg.radius_bit_dia_mm,
                source: "config",
                feed: feedFor(flyCfg.radius_bit_dia_mm),
              };
            } else {
              const cribBits = (opts.toolCrib?.tools ?? [])
                .filter((t) => t.kind === "radius-bit" && typeof t.radius_mm === "number")
                .map((t) => ({
                  radius: t.radius_mm as number,
                  dia: t.dia_mm,
                  source: `tool crib ${t.id}`,
                  feed: feedFor(t.dia_mm, t.feeds?.feed_mm_s),
                }));
              const matching = cribBits
                .filter((b) => Math.abs(b.radius - R) <= radiusTol &&
                  roundoverRadiusBitPlacement(R, b.radius, b.dia) !== null)
                .sort((x, y) => x.dia - y.dia);
              bitRecorded = matching[0] ??
                cribBits.sort((x, y) =>
                  Math.abs(x.radius - R) - Math.abs(y.radius - R))[0] ??
                null;
            }
            const bitPlace = bitRecorded
              ? roundoverRadiusBitPlacement(R, bitRecorded.radius, bitRecorded.dia)
              : null;
            const bitMismatch = bitRecorded !== null &&
              Math.abs(bitRecorded.radius - R) > radiusTol;
            if (bitRecorded && !bitMismatch && bitPlace) bit = bitRecorded;
            const bitEst = bit && bitPlace
              ? (perim + 2 * Math.PI * bitPlace.axisOffsetMm) / bit.feed
              : null;
            const bitWhy = bitRecorded === null
              ? `no radius bit named in config and none in the tool crib — name a matching ` +
                `R${fmt(R)} mm radius bit in config roundover.radius_bit_radius_mm/radius_bit_dia_mm ` +
                `or record one in the tool crib (tool data is never invented)`
              : bitMismatch
                ? `recorded radius-bit R${fmt(bitRecorded.radius)} mm dia ${fmt(bitRecorded.dia)} mm ` +
                  `from ${bitRecorded.source} does not match measured R${fmt(R)} mm within ` +
                  `${fmt(radiusTol)} mm tolerance — radius-bit route not flown`
                : !bitPlace
                  ? `recorded radius-bit R${fmt(bitRecorded.radius)} mm dia ${fmt(bitRecorded.dia)} mm ` +
                    `from ${bitRecorded.source} has no positive minor/bearing diameter ` +
                    `(dia must exceed 2*radius) — radius-bit route not flown`
                  : null;
            const prefer = flyCfg.prefer;
            let route: "ball-nose" | "radius-bit" | null = null;
            if (prefer === "radius-bit" && bit) route = "radius-bit";
            else if (prefer === "ball-nose" && ballOk) route = "ball-nose";
            else if (bit && ballOk) {
              route = bitEst! <= ballEst! ? "radius-bit" : "ball-nose";
            } else if (bit) route = "radius-bit";
            else if (ballOk) route = "ball-nose";
            const layerName = edge === "bottom"
              ? `ROUNDOVER_SIDE_B_R${fmt(R)}`
              : `ROUNDOVER_R${fmt(R)}`;
            const sidePhrase = edge === "bottom"
              ? `to fly in the side-B setup before the side-B profile ` +
                `(without a ready flip setup it is named not flown at plan); `
              : `before the profile; `;
            const routeChoice = (ballOk && bit) || prefer
              ? {
                  ...(ballOk ? {
                    ball_passes: ballPriced!.passes,
                    ball_est_seconds: pyRound(ballEst!, 1),
                  } : {}),
                  ...(bit ? { radius_bit_est_seconds: pyRound(bitEst!, 1) } : {}),
                  ...(prefer ? { prefer } : {}),
                }
              : undefined;
            if (route === null) {
              notFlown(measured, `${ballWhy}; ${bitWhy}`);
            } else if (route === "radius-bit") {
              roundoverDetections.push({
                edge,
                segs: edgeSegs,
                poly: edgePoly,
                radiusMm: R,
                route,
                ballDiaMm: 0,
                bitRadiusMm: bit!.radius,
                bitDiaMm: bit!.dia,
                radiusTolMm: radiusTol,
                ...(routeChoice ? { routeChoice } : {}),
                depthMm: bitPlace!.tipDepthMm,
                scallopMm: 0,
                passes: 1,
                stepoverMm: 0,
                toolSource: bit!.source,
                layerName,
              });
              for (const c of collected.cands) roundoverFaces.add(c.face);
              const choiceNote = prefer === "radius-bit"
                ? `config preference roundover.prefer=radius-bit honoured` +
                  (ballOk
                    ? ` over the ball-nose route (${ballPriced!.passes} passes at scallop target ` +
                      `${fmt(scallopMm)} mm, est ${fmt(ballEst!)} s) at est ${fmt(bitEst!)} s cutting (length/feed)`
                    : `; ball-nose route unavailable (${ballWhy})`)
                : ballOk
                  ? `chosen over the ball-nose route (${ballPriced!.passes} passes at scallop target ` +
                    `${fmt(scallopMm)} mm, est ${fmt(ballEst!)} s) at est ${fmt(bitEst!)} s cutting (length/feed)`
                  : `ball-nose route unavailable (${ballWhy}); est ${fmt(bitEst!)} s cutting (length/feed)`;
              flags.push(
                `roundover_detected: ${measured} — ${layerName} layer proposed with radius-bit ` +
                  `R${fmt(bit!.radius)} mm dia ${fmt(bit!.dia)} mm from ${bit!.source}, ` +
                  `1 contour pass (axis offset ${fmt(bitPlace!.axisOffsetMm)} mm from the ${edge} contour, ` +
                  `tip ${fmt(bitPlace!.tipDepthMm)} mm below the ${edge} face), ${choiceNote}, ` +
                  sidePhrase +
                  `no scallop residual; form-tool groove/ledge removal decomposed in sim extra/envelope ` +
                  `(opt out with config roundover.fly=false)`,
              );
            } else {
              roundoverDetections.push({
                edge,
                segs: edgeSegs,
                poly: edgePoly,
                radiusMm: R,
                route,
                ballDiaMm: ball!.dia,
                bitRadiusMm: 0,
                bitDiaMm: 0,
                radiusTolMm: radiusTol,
                ...(routeChoice ? { routeChoice } : {}),
                depthMm: R + ball!.dia / 2,
                scallopMm,
                passes: ballPriced!.passes,
                stepoverMm: ballPriced!.stepoverMm,
                toolSource: ball!.source,
                layerName,
              });
              for (const c of collected.cands) roundoverFaces.add(c.face);
              // Decomposed radius-bit disposition, only
              // when a bit/preference exists — the
              // no-bit flag stays byte-identical.
              const bitNote = bit
                ? prefer === "ball-nose"
                  ? ` radius-bit route priced (R${fmt(bit.radius)} mm dia ${fmt(bit.dia)} mm from ` +
                    `${bit.source}, 1 pass, est ${fmt(bitEst!)} s) but config preference ` +
                    `roundover.prefer=ball-nose honoured;`
                  : ` radius-bit route priced (R${fmt(bit.radius)} mm dia ${fmt(bit.dia)} mm from ` +
                    `${bit.source}, 1 pass, est ${fmt(bitEst!)} s) but the ball-nose route is ` +
                    `faster at est ${fmt(ballEst!)} s;`
                : bitRecorded
                  ? ` ${bitWhy};`
                  : prefer === "radius-bit"
                    ? ` config preference roundover.prefer=radius-bit cannot be honoured (${bitWhy});`
                    : "";
              flags.push(
                `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
                  `${fmt(ball!.dia)} mm from ${ball!.source}, ${ballPriced!.passes} contour passes at scallop target ` +
                  `${fmt(scallopMm)} mm (arc stepover ${fmt(ballPriced!.stepoverMm)} mm), ` +
                  sidePhrase +
                  `scallop residual and corner-ledge removal decomposed in sim extra/envelope` +
                  bitNote +
                  ` (opt out with config roundover.fly=false)`,
              );
            }
          }
        }
      }
    };
    const top = collectEdge("top");
    measureRoundEdge("top", top, topFaces);
    const bottom = collectEdge("bottom");
    measureRoundEdge("bottom", bottom, bottomFaces);

    // ---- pocket-top / hole-edge roundover rings
    // (v428pocketholeroundover): a uniform fillet ring
    // on a top-face inner wire (the opening contour;
    // wall = contour shrunk by R, validated against
    // the pocket outline / hole diameter; face-area
    // coverage rings the contour; depth + interior
    // clearance measured). The pocket outline / hole
    // kind is corrected to the wall whether flown or
    // not (a thru hole under the ring drills; rebate /
    // merged-opening / blind_bottom artifacts consumed
    // where the ring owns them). It flies only with a
    // recorded ball whose groove clears the pocket
    // floor / hole bottom (depth >= R+rb, thru holes
    // exempt) and the opposite wall (clearance > ball
    // dia), passes offset inward from the opening,
    // after the pocket/drill and before the profile.
    // No tool / groove collision: roundover_not_flown
    // with the binding reason + remedy, post stands.
    // Partial / mixed radii / BSpline / radius past
    // the floor (no wall band): roundover_ambiguous,
    // no layer guessed. A bottom internal ring
    // (v428bottominternalroundover) emits a SIDE_B
    // layer priced ball-nose vs radius-bit like the
    // outer routes, flown only in a ready flip setup
    // (synthesis strips + names otherwise; hole
    // corrected thru, band census consumed). A
    // countersink cone is never a candidate (taper
    // face), so it is never double-flown. Floor
    // fillets (z-band below the top face) are the
    // bull-nose signal, not this census.
    const outerCandFaces = new Set(
      [...top.cands, ...bottom.cands].map((c) => c.face),
    );
    const claimedInternal = new Set<FaceRec>();
    // Exact distance to contour segments (sampled-poly
    // boundary chords cut sharp corners and overstate
    // the corner distance by ~1.5 mm at R2).
    const distToClassSegs = (pt: Pt, list: ClassSeg[]): number => {
      let best = Infinity;
      for (const sg of list) {
        if (sg.kind === "line") {
          const dx = sg.p2.x - sg.p1.x;
          const dy = sg.p2.y - sg.p1.y;
          const l2 = dx * dx + dy * dy;
          const t = l2 === 0 ? 0 : Math.max(0, Math.min(1,
            ((pt.x - sg.p1.x) * dx + (pt.y - sg.p1.y) * dy) / l2));
          best = Math.min(best, Math.hypot(
            pt.x - (sg.p1.x + t * dx), pt.y - (sg.p1.y + t * dy)));
        } else if (sg.kind === "arc" || sg.kind === "circle") {
          best = Math.min(best,
            Math.abs(Math.hypot(pt.x - sg.c.x, pt.y - sg.c.y) - sg.r));
          if (sg.kind === "arc") {
            for (const a of [sg.a0, sg.a1]) {
              const rad = (a * Math.PI) / 180;
              best = Math.min(best, Math.hypot(
                pt.x - (sg.c.x + sg.r * Math.cos(rad)),
                pt.y - (sg.c.y + sg.r * Math.sin(rad))));
            }
          }
        }
      }
      return best;
    };
    const measureInternal = (edge: "top" | "bottom"): void => {
      const wires = edge === "top" ? topInner : bottomInner;
      for (const w of wires) {
        // Merge collinear consecutive line segments
        // (kernel wires split straight edges at tangent
        // points; a split segment shorter than the
        // shrink makes the miter offset fail past it).
        const rawSegs = wireSegments(kernel, w);
        const segs: ClassSeg[] = [];
        for (const sg of rawSegs) {
          const prev = segs[segs.length - 1];
          if (
            prev?.kind === "line" && sg.kind === "line" &&
            Math.abs(prev.p2.x - sg.p1.x) < 1e-6 &&
            Math.abs(prev.p2.y - sg.p1.y) < 1e-6
          ) {
            const d1x = prev.p2.x - prev.p1.x, d1y = prev.p2.y - prev.p1.y;
            const d2x = sg.p2.x - sg.p1.x, d2y = sg.p2.y - sg.p1.y;
            if (
              Math.abs(d1x * d2y - d1y * d2x) < 1e-6 &&
              d1x * d2x + d1y * d2y > 0
            ) {
              segs[segs.length - 1] = { kind: "line", p1: prev.p1, p2: sg.p2 };
              continue;
            }
          }
          segs.push(sg);
        }
        if (segs.length > 1) {
          const first = segs[0]!;
          const last = segs[segs.length - 1]!;
          if (
            first.kind === "line" && last.kind === "line" &&
            Math.abs(last.p2.x - first.p1.x) < 1e-6 &&
            Math.abs(last.p2.y - first.p1.y) < 1e-6
          ) {
            const d1x = last.p2.x - last.p1.x, d1y = last.p2.y - last.p1.y;
            const d2x = first.p2.x - first.p1.x, d2y = first.p2.y - first.p1.y;
            if (
              Math.abs(d1x * d2y - d1y * d2x) < 1e-6 &&
              d1x * d2x + d1y * d2y > 0
            ) {
              segs[0] = { kind: "line", p1: last.p1, p2: first.p2 };
              segs.pop();
            }
          }
        }
        const poly = wireSamplePoints(kernel, w);
        if (!segs.length || poly.length < 3) continue;
        const ob = segsBbox(segs);
        const inOpening = (f: FaceRec): boolean => {
          const cx = (f.bbox.xmin + f.bbox.xmax) / 2;
          const cy = (f.bbox.ymin + f.bbox.ymax) / 2;
          return (
            (pointInPolygon(cx, cy, poly) ||
              distToPolyBoundary(cx, cy, poly) <= 0.1) &&
            f.bbox.xmin >= ob[0] - 0.15 && f.bbox.xmax <= ob[2] + 0.15 &&
            f.bbox.ymin >= ob[1] - 0.15 && f.bbox.ymax <= ob[3] + 0.15
          );
        };
        const cands: RoundCand[] = [];
        const bspline: { face: FaceRec; radius: number }[] = [];
        const bandFaces: FaceRec[] = [];
        for (const info of nonprismInfo) {
          const f = info.face;
          if (outerCandFaces.has(f) || claimedInternal.has(f)) continue;
          const atEdge = edge === "top"
            ? Math.abs(f.bbox.zmax - zmax) <= 0.06 && f.bbox.zmin > zmin + 0.05
            : Math.abs(f.bbox.zmin - zmin) <= 0.06 && f.bbox.zmax < zmax - 0.05;
          if (!atEdge || !inOpening(f)) continue;
          bandFaces.push(f);
          const zSpan = f.bbox.zmax - f.bbox.zmin;
          if (info.kind === "fillet" && typeof info.radius === "number") {
            const horizontalCyl =
              info.axis !== undefined && Math.abs(info.axis[2]!) <= 0.1;
            if (
              (horizontalCyl || info.majorRadius !== undefined) &&
              Math.abs(zSpan - info.radius) <= Math.max(0.1, 0.1 * info.radius)
            ) {
              cands.push({
                face: f, radius: info.radius,
                label: info.majorRadius !== undefined ? "torus" : "cylinder",
              });
            }
          } else if (info.kind === "freeform") {
            const sd = kernel.surfaceData(f.handle);
            if (sd.kind === "sphere") {
              const centreZ = edge === "top" ? zmax - sd.radius : zmin + sd.radius;
              if (
                Math.abs(sd.location.z - centreZ) <= 0.1 &&
                Math.abs(zSpan - sd.radius) <= Math.max(0.1, 0.1 * sd.radius)
              ) {
                cands.push({ face: f, radius: sd.radius, label: "sphere corner" });
              }
            } else {
              const prof = measureBsplineProfile(f, zmin, zmax);
              if (prof.kind === "roundover") {
                bspline.push({ face: f, radius: prof.radius });
              }
            }
          }
        }
        if (!cands.length && !bspline.length) continue;
        for (const c of cands) claimedInternal.add(c.face);
        for (const b of bspline) claimedInternal.add(b.face);
        const loc0 = edge === "bottom" ? "bottom internal" : "internal top";
        if (bspline.length && cands.length) {
          ambiguous(
            `${loc0}-edge fillet mixes circular faces with ${bspline.length} BSpline/non-circular roundover face(s) ` +
              `(measured R${fmt(bspline[0]!.radius)} mm) — the contour is not one circular arc family`,
          );
          continue;
        }
        if (bspline.length) {
          ambiguous(
            `${loc0}-edge fillet is a BSpline/non-circular roundover (measured R${fmt(bspline[0]!.radius)} mm, ` +
              `${bspline.length} face(s)) — no circular contour to fly; hand-router / hand post work stands`,
          );
          continue;
        }
        const radii = cands.map((c) => c.radius);
        if (Math.max(...radii) - Math.min(...radii) > radiusTol) {
          const named = [...new Set(radii.map((r) => fmt(r)))].join("/");
          ambiguous(
            `non-uniform ${loc0}-edge fillet radii R${named} mm on one opening ` +
              `(uniformity tolerance ${fmt(radiusTol)} mm) — one ball-nose contour family cannot fly differing radii`,
          );
          continue;
        }
        const R = radii.reduce((a, b) => a + b, 0) / radii.length;
        if (!(R >= 0.2)) {
          ambiguous(
            `${loc0}-edge fillet R${fmt(R)} mm is below the measurable 0.20 mm floor`,
          );
          continue;
        }
        if (segs.some((sg) => sg.kind === "poly")) {
          ambiguous(
            `${loc0}-edge opening contour carries spline/poly segments the roundover offset cannot fly (non-circular fillet)`,
          );
          continue;
        }
        // ---- partial internal span
        // (v428partialinternalroundover top,
        // v428bottompartialinternal bottom): fillet faces
        // covering well under the full ring are a partial
        // pocket-top / hole-edge span. Measure the span
        // from the solid (straight segment on the opening
        // contour + inward normal, or arc centre/radii/
        // angles/sweep; corner/step/flat terminations;
        // pocket/hole ownership, depth, clearance), fly
        // exactly it with a recorded ball-nose, or name
        // the binding obstruction. A bottom span emits a
        // SIDE_B layer synthesis flies only in a ready
        // flip setup — never from side A. A measurement
        // failure at near-ring coverage (>=0.7; a full
        // torus ring reads ~0.88 by torus area) falls
        // through to the full-ring path below.
        const expectAreaP = segsPerimeter(segs) * ((Math.PI / 2) * R);
        const faceAreaP = cands.reduce((a, c) => a + c.face.area, 0);
        if (expectAreaP > 0 && faceAreaP < 0.92 * expectAreaP) {
          const infoOf = (f: FaceRec) =>
            nonprismInfo.find((i) => i.face === f);
          const cylCands = cands.filter((c) => c.label === "cylinder");
          const torusCands = cands.filter((c) => c.label === "torus");
          const sphereCands = cands.filter((c) => c.label === "sphere corner");
          const extraBand = bandFaces.filter(
            (f) => !cands.some((c) => c.face === f),
          );
          let partial: PartialRoundoverSpan | null = null;
          let kind: "pocket_top" | "hole" | null = null;
          let depth = 0;
          let clearance = 0;
          let through = false;
          let pocket: PocketRec | undefined;
          let bottomPocket: BottomFeature | undefined;
          let hole: HoleRec | undefined;
          let measureWhy: string | null = null;
          const pLoc = edge === "bottom" ? "bottom " : "";
          if (extraBand.length) {
            measureWhy =
              `partial ${pLoc}internal-edge fillet R${fmt(R)} mm terminates in ${extraBand.length} ledge/blend/draft band face(s) ` +
              `the span cannot measure cleanly — ledge/blend/draft termination, not flown; hand-router / hand post work stands`;
          } else if (cylCands.length === 1 && !torusCands.length && sphereCands.length <= 2) {
            const info = infoOf(cylCands[0]!.face);
            const ax = info?.axis;
            const axLen = ax ? Math.hypot(ax[0]!, ax[1]!) : 0;
            if (!ax || axLen < 0.5) {
              measureWhy = `partial pocket-top fillet R${fmt(R)} mm: cylinder axis does not measure a straight span`;
            } else {
              let ux = ax[0]! / axLen;
              let uy = ax[1]! / axLen;
              // Opening line segment parallel to the axis
              // at R/2 from the fillet face centre.
              const fc = cylCands[0]!.face;
              const fcx = (fc.bbox.xmin + fc.bbox.xmax) / 2;
              const fcy = (fc.bbox.ymin + fc.bbox.ymax) / 2;
              let bestSeg: { p1: Pt; p2: Pt } | null = null;
              let bestErr = Infinity;
              for (const sg of segs) {
                if (sg.kind !== "line") continue;
                const dx = sg.p2.x - sg.p1.x;
                const dy = sg.p2.y - sg.p1.y;
                const len = Math.hypot(dx, dy);
                if (len < 1) continue;
                if (Math.abs((dx * uy - dy * ux) / len) > 0.02) continue;
                const mx = (sg.p1.x + sg.p2.x) / 2;
                const my = (sg.p1.y + sg.p2.y) / 2;
                const err = Math.abs(Math.hypot(mx - fcx, my - fcy) - R / 2);
                if (err < bestErr) { bestErr = err; bestSeg = sg; }
              }
              if (!bestSeg || bestErr > 0.35) {
                measureWhy =
                  `partial pocket-top fillet R${fmt(R)} mm: no opening contour segment measures the straight span ` +
                  `(ledge/blend termination or another feature moves the outline) — not flown`;
              } else {
                // Inward normal: from the span toward the
                // opening interior.
                let nx = -uy;
                let ny = ux;
                const mx = (bestSeg.p1.x + bestSeg.p2.x) / 2;
                const my = (bestSeg.p1.y + bestSeg.p2.y) / 2;
                if (!pointInPolygon(mx + nx * R, my + ny * R, poly) &&
                    pointInPolygon(mx - nx * R, my - ny * R, poly)) {
                  nx = -nx; ny = -ny;
                }
                // Order endpoints so the normal is the
                // left normal of the span direction.
                let e1 = bestSeg.p1;
                let e2 = bestSeg.p2;
                ux = e2.x - e1.x;
                uy = e2.y - e1.y;
                const spanLen = Math.hypot(ux, uy);
                ux /= spanLen; uy /= spanLen;
                if (ux * ny - uy * nx < 0) {
                  [e1, e2] = [e2, e1];
                  ux = -ux; uy = -uy;
                }
                // Pocket ownership: a wall edge parallel
                // to the span, R inward, overlapping it.
                // Deepest first: the rebate strip at the
                // band floor also carries a matching edge
                // at depth R — the real pocket owns it.
                for (const pk of edge === "top"
                  ? [...pockets].sort((a, b) => b.depth - a.depth)
                  : []) {
                  if (pk.suppressed || !pk.poly.length) continue;
                  for (const sg of pk.segs) {
                    if (sg.kind !== "line") continue;
                    const dx = sg.p2.x - sg.p1.x;
                    const dy = sg.p2.y - sg.p1.y;
                    const len = Math.hypot(dx, dy);
                    if (len < 1) continue;
                    if (Math.abs((dx * uy - dy * ux) / len) > 0.02) continue;
                    const off = (sg.p1.x - e1.x) * nx + (sg.p1.y - e1.y) * ny;
                    if (Math.abs(off - R) > 0.2) continue;
                    const t0 = Math.min(
                      (sg.p1.x - e1.x) * ux + (sg.p1.y - e1.y) * uy,
                      (sg.p2.x - e1.x) * ux + (sg.p2.y - e1.y) * uy);
                    const t1 = Math.max(
                      (sg.p1.x - e1.x) * ux + (sg.p1.y - e1.y) * uy,
                      (sg.p2.x - e1.x) * ux + (sg.p2.y - e1.y) * uy);
                    if (t1 < 0 || t0 > spanLen) continue;
                    pocket = pk;
                    const wallT0 = t0;
                    const wallT1 = t1;
                    const term: [string, string] = [
                      0 <= wallT0 + R + 0.2 ? "corner" : "step",
                      spanLen >= wallT1 - R - 0.2 ? "corner" : "step",
                    ];
                    clearance = Math.max(0, ...pk.poly.map(
                      (pt) => (pt.x - sg.p1.x) * nx + (pt.y - sg.p1.y) * ny));
                    depth = pk.depth;
                    partial = {
                      kind: "straight",
                      span_length_mm: pyRound(spanLen, 3),
                      endpoints_mm: [
                        [pyRound(e1.x, 3) + 0, pyRound(e1.y, 3) + 0],
                        [pyRound(e2.x, 3) + 0, pyRound(e2.y, 3) + 0],
                      ],
                      normal_mm: [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0],
                      termination: term,
                    };
                    kind = "pocket_top";
                    break;
                  }
                  if (partial) break;
                }
                if (!partial && edge === "bottom") {
                  // Bottom pocket ownership
                  // (v428bottompartialinternal): a census
                  // bottom-pocket footprint edge parallel
                  // to the span, R inward, overlapping it.
                  // Deepest first; a corner-ledge band
                  // census pocket carries no clearance run
                  // past its wall edge and never owns it.
                  for (const bf of bottomFeatures
                    .filter((f) => f.type === "pocket")
                    .sort((a, b) => b.depth_mm - a.depth_mm)) {
                    const fp = bf.footprint_mm;
                    const corners: Pt[] = [
                      { x: fp[0], y: fp[1] }, { x: fp[2], y: fp[1] },
                      { x: fp[2], y: fp[3] }, { x: fp[0], y: fp[3] },
                    ];
                    for (let ci = 0; ci < 4; ci++) {
                      const sg = {
                        p1: corners[ci]!,
                        p2: corners[(ci + 1) % 4]!,
                      };
                      const dx = sg.p2.x - sg.p1.x;
                      const dy = sg.p2.y - sg.p1.y;
                      const len = Math.hypot(dx, dy);
                      if (len < 1) continue;
                      if (Math.abs((dx * uy - dy * ux) / len) > 0.02) continue;
                      const off = (sg.p1.x - e1.x) * nx + (sg.p1.y - e1.y) * ny;
                      if (Math.abs(off - R) > 0.2) continue;
                      const t0 = Math.min(
                        (sg.p1.x - e1.x) * ux + (sg.p1.y - e1.y) * uy,
                        (sg.p2.x - e1.x) * ux + (sg.p2.y - e1.y) * uy);
                      const t1 = Math.max(
                        (sg.p1.x - e1.x) * ux + (sg.p1.y - e1.y) * uy,
                        (sg.p2.x - e1.x) * ux + (sg.p2.y - e1.y) * uy);
                      if (t1 < 0 || t0 > spanLen) continue;
                      const run = Math.max(0, ...corners.map(
                        (pt) => (pt.x - sg.p1.x) * nx + (pt.y - sg.p1.y) * ny));
                      if (run <= 0.1) continue;
                      bottomPocket = bf;
                      clearance = run;
                      depth = bf.depth_mm;
                      partial = {
                        kind: "straight",
                        span_length_mm: pyRound(spanLen, 3),
                        endpoints_mm: [
                          [pyRound(e1.x, 3) + 0, pyRound(e1.y, 3) + 0],
                          [pyRound(e2.x, 3) + 0, pyRound(e2.y, 3) + 0],
                        ],
                        normal_mm: [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0],
                        termination: [
                          0 <= t0 + R + 0.2 ? "corner" : "step",
                          spanLen >= t1 - R - 0.2 ? "corner" : "step",
                        ],
                      };
                      kind = "pocket_top";
                      break;
                    }
                    if (partial) break;
                  }
                }
                if (!partial) {
                  measureWhy =
                    `partial ${pLoc}pocket-top fillet R${fmt(R)} mm: span (${fmt(e1.x)},${fmt(e1.y)})-(${fmt(e2.x)},${fmt(e2.y)}) ` +
                    `matches no pocket wall edge R inward — no wall-band ownership decomposed, not flown`;
                }
              }
            }
          } else if (torusCands.length === 1 && !cylCands.length && !sphereCands.length) {
            const info = infoOf(torusCands[0]!.face);
            const sd = kernel.surfaceData(torusCands[0]!.face.handle);
            const contourR = info?.majorRadius;
            if (sd.kind !== "torus" || typeof contourR !== "number") {
              measureWhy = `partial internal-edge fillet R${fmt(R)} mm: torus centre does not measure an arc span`;
            } else {
              const cx = sd.location.x;
              const cy = sd.location.y;
              const wallR = contourR - R;
              const arcSeg = segs.find(
                (sg) => sg.kind === "arc" &&
                  Math.abs(sg.c.x - cx) <= 0.2 && Math.abs(sg.c.y - cy) <= 0.2 &&
                  Math.abs(sg.r - contourR) <= 0.2,
              );
              if (!arcSeg || arcSeg.kind !== "arc" || !(wallR > 0)) {
                measureWhy =
                  `partial internal-edge fillet R${fmt(R)} mm: no opening arc segment measures the torus span ` +
                  `(ledge/blend termination or another feature moves the outline) — not flown`;
              } else {
                // Sweep direction from face area: the
                // torus patch area prices the swept span.
                const ccwSweep = pyMod(arcSeg.a1 - arcSeg.a0, 360);
                const areaFor = (sweepDeg: number) =>
                  contourR * ((sweepDeg * Math.PI) / 180) *
                  ((Math.PI / 2) * R) * (1 - R / (2 * contourR));
                const ccw = Math.abs(areaFor(ccwSweep) - faceAreaP) <=
                  Math.abs(areaFor(360 - ccwSweep) - faceAreaP);
                const sweep = ccw ? ccwSweep : 360 - ccwSweep;
                const start = ccw ? arcSeg.a0 : arcSeg.a1;
                const end = ccw ? arcSeg.a1 : arcSeg.a0;
                const ptAt = (a: number): [number, number] => [
                  pyRound(cx + contourR * Math.cos((a * Math.PI) / 180), 3) + 0,
                  pyRound(cy + contourR * Math.sin((a * Math.PI) / 180), 3) + 0,
                ];
                const endpoints: [[number, number], [number, number]] =
                  [ptAt(start), ptAt(end)];
                const flatAt = (e: [number, number]) => segs.some(
                  (sg) => sg.kind === "line" &&
                    (Math.hypot(sg.p1.x - e[0], sg.p1.y - e[1]) <= 0.2 ||
                     Math.hypot(sg.p2.x - e[0], sg.p2.y - e[1]) <= 0.2));
                if (!flatAt(endpoints[0]) || !flatAt(endpoints[1])) {
                  measureWhy =
                    `partial ${pLoc}internal-edge fillet R${fmt(R)} mm arc span does not terminate in flat radial steps ` +
                    `(ledge/blend termination) — not flown; hand-router / hand post work stands`;
                } else {
                  hole = holes.find(
                    (h) => Math.abs(h.cx - cx) <= 0.2 &&
                      Math.abs(h.cy - cy) <= 0.2 &&
                      Math.abs(h.dia - 2 * wallR) <= 0.2,
                  );
                  if (hole) {
                    kind = "hole";
                    through = edge === "bottom"
                      ? Math.abs(hole.z1 - zmax) <= 0.05
                      : Math.abs(hole.z0 - zmin) <= 0.05;
                    depth = through
                      ? thickness
                      : edge === "bottom" ? hole.z1 - zmin : zmax - hole.z0;
                    clearance = hole.dia;
                  } else if (edge === "bottom") {
                    // Bottom circ pocket ownership: the
                    // census footprint is the wall circle's
                    // bbox (centre + wall radius both axes).
                    bottomPocket = bottomFeatures.find(
                      (bf) => bf.type === "pocket" &&
                        Math.abs((bf.footprint_mm[0] + bf.footprint_mm[2]) / 2 - cx) <= 0.2 &&
                        Math.abs((bf.footprint_mm[1] + bf.footprint_mm[3]) / 2 - cy) <= 0.2 &&
                        Math.abs((bf.footprint_mm[2] - bf.footprint_mm[0]) / 2 - wallR) <= 0.2 &&
                        Math.abs((bf.footprint_mm[3] - bf.footprint_mm[1]) / 2 - wallR) <= 0.2,
                    );
                    if (bottomPocket) {
                      kind = "pocket_top";
                      depth = bottomPocket.depth_mm;
                      clearance = 2 * wallR;
                    }
                  } else {
                    pocket = pockets.find(
                      (pk) => !pk.suppressed && pk.poly.length &&
                        pk.segs.some((sg) => sg.kind === "circle" &&
                          Math.abs(sg.c.x - cx) <= 0.2 &&
                          Math.abs(sg.c.y - cy) <= 0.2 &&
                          Math.abs(sg.r - wallR) <= 0.2),
                    );
                    if (pocket) {
                      kind = "pocket_top";
                      depth = pocket.depth;
                      clearance = 2 * wallR;
                    }
                  }
                  if (!kind) {
                    measureWhy =
                      `partial ${pLoc}internal-edge fillet R${fmt(R)} mm arc span at (${fmt(cx)},${fmt(cy)}) contour R${fmt(contourR)} ` +
                      `matches no pocket outline or hole wall — no wall-band ownership decomposed, not flown`;
                  } else {
                    partial = {
                      kind: "arc",
                      span_length_mm: pyRound(
                        contourR * ((sweep * Math.PI) / 180), 3),
                      endpoints_mm: endpoints,
                      termination: ["flat", "flat"],
                      centre_mm: [pyRound(cx, 3) + 0, pyRound(cy, 3) + 0],
                      contour_radius_mm: pyRound(contourR, 3),
                      wall_radius_mm: pyRound(wallR, 3),
                      start_angle_deg: pyRound(pyMod(start, 360), 3) + 0,
                      end_angle_deg: pyRound(pyMod(end, 360), 3) + 0,
                      sweep_deg: pyRound(sweep, 3),
                      ccw,
                    };
                  }
                }
              }
            }
          } else {
            measureWhy =
              `partial ${pLoc}internal-edge fillet R${fmt(R)} mm carries ${cylCands.length} straight / ` +
              `${torusCands.length} arc / ${sphereCands.length} corner span face(s) — multiple or mixed partial spans ` +
              `are not flown in this slice; hand-router / hand post work stands`;
          }
          if (!partial || !kind) {
            if (faceAreaP >= 0.7 * expectAreaP) {
              // Near-ring coverage: the full-ring path
              // below owns the disposition.
            } else {
              ambiguous(measureWhy ??
                `partial ${pLoc}internal-edge fillet R${fmt(R)} mm span does not measure cleanly — not flown`);
              continue;
            }
          } else {
            // Corrections where the span owns the
            // artifacts, whether flown or not.
            const notes: string[] = [];
            if (pocket) {
              let rebate = 0;
              for (const pk of pockets) {
                if (pk === pocket || !pk.poly.length) continue;
                if (Math.abs(pk.z - (zmax - R)) > 0.06) continue;
                const owned = pk.poly.every(
                  (pt) =>
                    (pointInPolygon(pt.x, pt.y, poly) ||
                      distToClassSegs(pt, segs) <= 0.2) &&
                    distToClassSegs(pt, segs) <= R + 0.4,
                );
                if (!owned) continue;
                if (!pk.suppressed) pk.suppressed = true;
                const flagPrefix =
                  `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(pk.z)}, depth ${fmt(pk.depth)}`;
                const fi = flags.findIndex((f) => f.startsWith(flagPrefix));
                if (fi >= 0) flags.splice(fi, 1);
                rebate++;
              }
              if (rebate) {
                notes.push(`${rebate} rebate pocket floor patch(es) at the roundover band suppressed (fillet band, not a pocket)`);
              }
              for (const cand of mergedCandidates) {
                if (cand.recovered) continue;
                const far = Math.max(0, ...cand.poly
                  .filter((pt) => !pointInPolygon(pt.x, pt.y, pocket.poly))
                  .map((pt) => distToClassSegs(pt, pocket.segs)));
                const candBb = [
                  Math.min(...cand.poly.map((pt) => pt.x)),
                  Math.min(...cand.poly.map((pt) => pt.y)),
                  Math.max(...cand.poly.map((pt) => pt.x)),
                  Math.max(...cand.poly.map((pt) => pt.y)),
                ];
                const pocketBb = segsBbox(pocket.segs);
                const bboxExpand = Math.max(
                  pocketBb[0] - candBb[0], pocketBb[1] - candBb[1],
                  candBb[2] - pocketBb[2], candBb[3] - pocketBb[3],
                );
                if (far > R * Math.SQRT2 + 0.2 || bboxExpand > R + 0.2) continue;
                const fi = flags.findIndex(
                  (f) =>
                    f.startsWith("THROUGH FEATURE MERGED WITH POCKET:") &&
                    f.includes(fmtPct(cand.farFrac)),
                );
                if (fi >= 0) flags.splice(fi, 1);
                cand.recovered = true;
                notes.push("merged-opening flag consumed (opening expansion is the partial fillet span)");
              }
              let vcarveArtifacts = 0;
              for (let i = flags.length - 1; i >= 0; i--) {
                if (flags[i]!.startsWith(
                  `vcarve_ambiguous: tapered-wall pocket floor Z ${fmt(zmax - R)}`,
                )) {
                  flags.splice(i, 1);
                  vcarveArtifacts++;
                }
              }
              if (vcarveArtifacts) {
                notes.push(`${vcarveArtifacts} tapered-wall v-carve artifact(s) at the band floor consumed (sphere corners)`);
              }
            }
            if (bottomPocket) {
              // Bottom band census pockets (corner
              // ledges at the fillet band) consumed where
              // the span owns them, full-ring form.
              const bands = bottomFeatures.filter(
                (bf) =>
                  bf !== bottomPocket && bf.type === "pocket" &&
                  Math.abs(bf.depth_mm - R) <= 0.06 &&
                  Math.abs(bf.floor_z_mm - (zmin + R)) <= 0.06 &&
                  bf.footprint_mm[0] >= ob[0] - 0.15 &&
                  bf.footprint_mm[1] >= ob[1] - 0.15 &&
                  bf.footprint_mm[2] <= ob[2] + 0.15 &&
                  bf.footprint_mm[3] <= ob[3] + 0.15,
              );
              for (const band of bands) {
                const fp = band.footprint_mm;
                const prefix =
                  `POCKET NOT FROM TOP (second-side pocket, cavity opens downward): ` +
                  `footprint (${fmt(fp[0])},${fmt(fp[1])})..(${fmt(fp[2])},${fmt(fp[3])})`;
                for (let i = flags.length - 1; i >= 0; i--) {
                  if (flags[i]!.startsWith(prefix)) flags.splice(i, 1);
                }
                bottomFeatures.splice(bottomFeatures.indexOf(band), 1);
              }
              if (bands.length) {
                notes.push(`${bands.length} bottom band census pocket(s) consumed (fillet band, not second-side pockets)`);
              }
            }
            if (hole) {
              if (through && hole.kind !== "thru") {
                hole.kind = "thru";
                if (edge === "bottom") hole.z0 = zmin;
                else hole.z1 = zmax;
                notes.push("hole corrected to thru at the wall diameter (drills from the top)");
              }
              for (let i = throughCuts.length - 1; i >= 0; i--) {
                const tcBb = [
                  Math.min(...throughCuts[i]!.poly.map((pt) => pt.x)),
                  Math.min(...throughCuts[i]!.poly.map((pt) => pt.y)),
                  Math.max(...throughCuts[i]!.poly.map((pt) => pt.x)),
                  Math.max(...throughCuts[i]!.poly.map((pt) => pt.y)),
                ];
                if (Math.abs(tcBb[0] - ob[0]) <= 0.2 &&
                    Math.abs(tcBb[1] - ob[1]) <= 0.2 &&
                    Math.abs(tcBb[2] - ob[2]) <= 0.2 &&
                    Math.abs(tcBb[3] - ob[3]) <= 0.2) {
                  throughCuts.splice(i, 1);
                  notes.push("spurious through-cut opening consumed (partial fillet span opening, hole drills at the wall)");
                }
              }
            }
            const spanText = partial.kind === "straight"
              ? `span (${fmt(partial.endpoints_mm[0][0])},${fmt(partial.endpoints_mm[0][1])})-` +
                `(${fmt(partial.endpoints_mm[1][0])},${fmt(partial.endpoints_mm[1][1])}) length ${fmt(partial.span_length_mm)} mm`
              : `arc span centre (${fmt(partial.centre_mm![0])},${fmt(partial.centre_mm![1])}) ` +
                `contour R${fmt(partial.contour_radius_mm!)} wall R${fmt(partial.wall_radius_mm!)} ` +
                `sweep ${fmt(partial.sweep_deg!)} deg length ${fmt(partial.span_length_mm)} mm`;
            const measured =
              `partial ${pLoc}${kind === "hole" ? "hole-edge" : "pocket-top"} roundover R${fmt(R)} mm ` +
              `(${cands.length} fillet face(s)), ${spanText}, ` +
              `termination ${partial.termination[0]}/${partial.termination[1]}, sharp remainder uncut, ` +
              `depth ${fmt(depth)} mm, interior clearance ${fmt(clearance)} mm` +
              (notes.length ? `, ${notes.join(", ")}` : "");
            const handRemedy = kind === "hole"
              ? "break the edge by hand"
              : "round over with a handheld router";
            if (depth <= R + 0.05) {
              ambiguous(
                `${measured} — radius reaches past the ${kind === "hole" ? "hole bottom" : "pocket floor"} ` +
                  `(depth ${fmt(depth)} mm), no vertical wall band — not a partial roundover a contour family flies; redesign or hand work`,
              );
              continue;
            }
            const ball = selectBall();
            if (ball === null) {
              const bitNote =
                typeof flyCfg.radius_bit_radius_mm === "number" &&
                typeof flyCfg.radius_bit_dia_mm === "number"
                  ? `; recorded radius bit R${fmt(flyCfg.radius_bit_radius_mm)} mm dia ` +
                    `${fmt(flyCfg.radius_bit_dia_mm)} mm is not flown — partial-span ` +
                    `entry/exit feathering is not proven safe for a form bit`
                  : "";
              notFlown(
                measured,
                `no ball-nose named in config and none in the tool crib — name one in config ` +
                  `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
                  `a partial internal span flies ball-nose only, never a radius bit or V-bit)${bitNote}`,
              );
              continue;
            }
            const rb = ball.dia / 2;
            const minSpan = partialRoundoverMinSpanMm({
              radiusMm: R, ballDiaMm: ball.dia,
            });
            if (partial.span_length_mm < minSpan - 1e-9) {
              notFlown(
                measured,
                `span ${fmt(partial.span_length_mm)} mm is too short for ball entry/exit feather ` +
                  `(feather zones need ${fmt(minSpan)} mm with a ${fmt(ball.dia)} mm ball) — ` +
                  `use a smaller ball or ${handRemedy}`,
              );
              continue;
            }
            if (!through && depth < R + rb - 1e-9) {
              notFlown(
                measured,
                `the ball groove reaches the ${kind === "hole" ? "hole bottom" : "pocket floor"}: depth ${fmt(depth)} mm < ` +
                  `R${fmt(R)} + ball radius ${fmt(rb)} mm — use a smaller ball (dia <= ${fmt(2 * Math.max(0, depth - R))} mm) ` +
                  `or ${handRemedy}`,
              );
              continue;
            }
            if (clearance <= ball.dia + 1e-9) {
              notFlown(
                measured,
                `narrow ${kind === "hole" ? "hole" : "pocket"}: the ball groove reaches the opposite wall ` +
                  `(interior clearance ${fmt(clearance)} mm <= ball dia ${fmt(ball.dia)} mm) — ` +
                  `use a smaller ball (dia < ${fmt(clearance)} mm) or ${handRemedy}`,
              );
              continue;
            }
            const priced = roundoverPassCount(R, ball.dia, scallopMm);
            if (priced === null || priced.passes > 361) {
              notFlown(
                measured,
                `scallop target ${fmt(scallopMm)} mm prices ${priced?.passes ?? "an unusable number of"} passes ` +
                  `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`,
              );
              continue;
            }
            let layerName = kind === "hole"
              ? `ROUNDOVER_HOLE_${edge === "bottom" ? "SIDE_B_" : ""}R${fmt(R)}`
              : `ROUNDOVER_POCKET_${edge === "bottom" ? "SIDE_B_" : ""}R${fmt(R)}`;
            if (roundoverDetections.some((d) => d.layerName === layerName)) {
              layerName += `_X${fmt((ob[0] + ob[2]) / 2)}_Y${fmt((ob[1] + ob[3]) / 2)}`;
            }
            roundoverDetections.push({
              edge: edge === "bottom"
                ? kind === "hole" ? "bottom_hole" : "bottom_pocket_top"
                : kind,
              segs,
              poly,
              radiusMm: R,
              route: "ball-nose",
              ballDiaMm: ball.dia,
              bitRadiusMm: 0,
              bitDiaMm: 0,
              radiusTolMm: radiusTol,
              depthMm: R + ball.dia / 2,
              scallopMm,
              passes: priced.passes,
              stepoverMm: priced.stepoverMm,
              toolSource: ball.source,
              layerName,
              internalDepthMm: depth,
              clearanceMm: clearance,
              ...(through ? { through: true } : {}),
              partial,
            });
            for (const c of cands) roundoverFaces.add(c.face);
            for (const f of bandFaces) roundoverFaces.add(f);
            const bitRefused = edge === "bottom" &&
              typeof flyCfg.radius_bit_radius_mm === "number" &&
              typeof flyCfg.radius_bit_dia_mm === "number"
              ? `radius-bit route refused by name (partial-span entry/exit feathering ` +
                `is not proven safe for a form bit); `
              : "";
            flags.push(
              `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
                `${fmt(ball.dia)} mm from ${ball.source}, ${priced.passes} contour passes at scallop target ` +
                `${fmt(scallopMm)} mm (arc stepover ${fmt(priced.stepoverMm)} mm), ` +
                (edge === "bottom"
                  ? `flown over exactly the measured partial span with feathered entry/exit ` +
                    `in the side-B setup after the side-B ${kind === "hole" ? "drill" : "pocket"} ` +
                    `and before the side-B profile, mirrored through the flip datum, ` +
                    `never extended past the span endpoints (without a ready flip setup ` +
                    `it is named not flown at plan); ${bitRefused}`
                  : `flown over exactly the measured partial span with feathered entry/exit after the ` +
                    `${kind === "hole" ? "drill" : "pocket"} and before the profile, never extended past the span endpoints; `) +
                `scallop and termination residual decomposed in sim extra/envelope ` +
                `(opt out with config roundover.fly=false)`,
            );
            continue;
          }
        }
        const wall = expandPocketOutline(segs, poly, -R);
        if (wall === null) {
          // A partial-edge fillet's opening (filleted
          // strip + sharp remainder) does not shrink to
          // a wall outline either; coverage separates
          // it from a radius past the interior width.
          const expectArea0 = segsPerimeter(segs) * ((Math.PI / 2) * R);
          const faceArea0 = cands.reduce((a, c) => a + c.face.area, 0);
          if (expectArea0 > 0 && faceArea0 < 0.7 * expectArea0) {
            let rebate = 0;
            for (const pk of pockets) {
              if (!pk.poly.length) continue;
              if (Math.abs(pk.z - (zmax - R)) > 0.06) continue;
              const owned = pk.poly.every(
                (pt) =>
                  (pointInPolygon(pt.x, pt.y, poly) ||
                    distToClassSegs(pt, segs) <= 0.2) &&
                  distToClassSegs(pt, segs) <= R + 0.4,
              );
              if (!owned) continue;
              if (!pk.suppressed) pk.suppressed = true;
              rebate++;
            }
            ambiguous(
              `${loc0}-edge fillet R${fmt(R)} mm: fillet face area ${pyFormatFixed(faceArea0, 0)} mm2 does not ring the opening contour ` +
                `(perimeter x quarter arc ${pyFormatFixed(expectArea0, 0)} mm2) — partial-edge roundover, not flown` +
                (rebate ? `, ${rebate} rebate pocket floor patch(es) at the roundover band suppressed` : ""),
            );
          } else {
            ambiguous(
              `${loc0}-edge fillet R${fmt(R)} mm: opening contour shrunk by the radius does not form a wall outline ` +
                `(radius past the interior width — no wall band)`,
            );
          }
          continue;
        }
        const wb = segsBbox(wall.segs);
        const wallCircle = wall.segs.length === 1 && wall.segs[0]!.kind === "circle"
          ? wall.segs[0]!
          : null;
        const hole = wallCircle
          ? holes.find(
              (h) =>
                Math.abs(h.cx - wallCircle.c.x) < 0.1 &&
                Math.abs(h.cy - wallCircle.c.y) < 0.1 &&
                Math.abs(h.dia - 2 * wallCircle.r) <= 0.15 &&
                (edge === "top"
                  ? Math.abs(h.z1 - (zmax - R)) <= 0.1
                  : Math.abs(h.z0 - (zmin + R)) <= 0.1),
            )
          : undefined;
        const pocket = !hole && edge === "top"
          ? pockets.find(
              (pk) =>
                !pk.suppressed && pk.depth > R + 0.05 && pk.poly.length &&
                Math.abs(segsBbox(pk.segs)[0] - wb[0]) <= 0.15 &&
                Math.abs(segsBbox(pk.segs)[1] - wb[1]) <= 0.15 &&
                Math.abs(segsBbox(pk.segs)[2] - wb[2]) <= 0.15 &&
                Math.abs(segsBbox(pk.segs)[3] - wb[3]) <= 0.15 &&
                wall.poly.every((pt) => distToClassSegs(pt, pk.segs) <= 0.3) &&
                pk.poly.every((pt) => distToClassSegs(pt, wall.segs) <= 0.3),
            )
          : undefined;
        const bottomPocket = !hole && edge === "bottom"
          ? bottomFeatures.find(
              (bf) =>
                bf.type === "pocket" && bf.depth_mm > R + 0.05 &&
                Math.abs(bf.footprint_mm[0] - wb[0]) <= 0.15 &&
                Math.abs(bf.footprint_mm[1] - wb[1]) <= 0.15 &&
                Math.abs(bf.footprint_mm[2] - wb[2]) <= 0.15 &&
                Math.abs(bf.footprint_mm[3] - wb[3]) <= 0.15,
            )
          : undefined;
        if (!hole && !pocket && !bottomPocket) {
          const shallowDepth = edge === "top"
            ? pockets.find(
                (pk) =>
                  pk.depth <= R + 0.05 && pk.poly.length &&
                  Math.abs(segsBbox(pk.segs)[0] - wb[0]) <= 0.15 &&
                  Math.abs(segsBbox(pk.segs)[1] - wb[1]) <= 0.15 &&
                  Math.abs(segsBbox(pk.segs)[2] - wb[2]) <= 0.15 &&
                  Math.abs(segsBbox(pk.segs)[3] - wb[3]) <= 0.15,
              )?.depth
            : bottomFeatures.find(
                (bf) =>
                  bf.type === "pocket" && bf.depth_mm <= R + 0.05 &&
                  Math.abs(bf.footprint_mm[0] - wb[0]) <= 0.15 &&
                  Math.abs(bf.footprint_mm[1] - wb[1]) <= 0.15 &&
                  Math.abs(bf.footprint_mm[2] - wb[2]) <= 0.15 &&
                  Math.abs(bf.footprint_mm[3] - wb[3]) <= 0.15,
              )?.depth_mm;
          ambiguous(
            shallowDepth !== undefined
              ? `${edge === "bottom" ? "bottom " : ""}pocket-top fillet R${fmt(R)} mm over pocket depth ${fmt(shallowDepth)} mm: radius reaches past the pocket floor, ` +
                `no vertical wall band — not a pocket-top roundover a contour family flies; redesign or hand work`
              : `${loc0}-edge fillet R${fmt(R)} mm: opening shrunk by the radius matches no pocket outline or hole wall ` +
                `(no wall-band ownership decomposed — island/boss edge or another feature moves the outline)`,
          );
          continue;
        }
        const isHole = hole !== undefined;
        const kind: "pocket_top" | "hole" = isHole ? "hole" : "pocket_top";
        const through = isHole && (edge === "top"
          ? Math.abs(hole!.z0 - zmin) <= 0.05
          : Math.abs(hole!.z1 - zmax) <= 0.05);
        const depth = isHole
          ? through
            ? thickness
            : edge === "top" ? zmax - hole!.z0 : hole!.z1 - zmin
          : pocket
            ? pocket.depth
            : bottomPocket!.depth_mm;
        // Interior clearance: hole diameter, or the
        // pocket collapse width (largest opening shrink
        // that still forms, less the radius, doubled).
        let clearance = isHole ? hole!.dia : 0;
        if (!isHole) {
          let lo = R;
          let hi = R + Math.min(ob[2] - ob[0], ob[3] - ob[1]) / 2 + 1;
          for (let i = 0; i < 16; i++) {
            const mid = (lo + hi) / 2;
            if (expandPocketOutline(segs, poly, -mid) !== null) lo = mid;
            else hi = mid;
          }
          // Offset guard tolerance lets the shrink
          // succeed ~0.025 mm past collapse; price the
          // clearance conservatively.
          clearance = Math.max(0, 2 * (lo - R) - 0.05);
        }
        // Corrections where the ring owns the artifacts,
        // whether flown or not.
        const notes: string[] = [];
        if (isHole && edge === "top") {
          if (through && hole!.kind !== "thru") {
            hole!.kind = "thru";
            hole!.z1 = zmax;
            notes.push("hole corrected to thru at the wall diameter (drills from the top)");
          } else if (!through && hole!.kind !== "blind_top") {
            hole!.kind = "blind_top";
            notes.push("hole corrected to blind-from-top at the wall diameter");
          }
        }
        if (isHole && edge === "bottom" && through && hole!.kind !== "thru") {
          hole!.kind = "thru";
          hole!.z0 = zmin;
          notes.push("hole corrected to thru at the wall diameter (drills from the top)");
        }
        if (pocket) {
          let rebate = 0;
          for (const pk of pockets) {
            if (pk === pocket || !pk.poly.length) continue;
            if (Math.abs(pk.z - (zmax - R)) > 0.06) continue;
            const owned = pk.poly.every(
              (pt) =>
                (pointInPolygon(pt.x, pt.y, poly) ||
                  distToClassSegs(pt, segs) <= 0.2) &&
                distToClassSegs(pt, segs) <= R + 0.4,
            );
            if (!owned) continue;
            if (!pk.suppressed) pk.suppressed = true;
            const flagPrefix =
              `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(pk.z)}, depth ${fmt(pk.depth)}`;
            const fi = flags.findIndex((f) => f.startsWith(flagPrefix));
            if (fi >= 0) flags.splice(fi, 1);
            rebate++;
          }
          if (rebate) {
            notes.push(`${rebate} rebate pocket floor patch(es) at the roundover band suppressed (fillet band, not a pocket)`);
          }
          for (const cand of mergedCandidates) {
            if (cand.recovered) continue;
            const far = Math.max(0, ...cand.poly
              .filter((pt) => !pointInPolygon(pt.x, pt.y, pocket.poly))
              .map((pt) => distToClassSegs(pt, pocket.segs)));
            // Opening expansion is R per side (corner
            // points sit R*sqrt2 from the wall corner);
            // the bbox expansion is the binding check.
            const candBb = [
              Math.min(...cand.poly.map((pt) => pt.x)),
              Math.min(...cand.poly.map((pt) => pt.y)),
              Math.max(...cand.poly.map((pt) => pt.x)),
              Math.max(...cand.poly.map((pt) => pt.y)),
            ];
            const pocketBb = segsBbox(pocket.segs);
            const bboxExpand = Math.max(
              pocketBb[0] - candBb[0], pocketBb[1] - candBb[1],
              candBb[2] - pocketBb[2], candBb[3] - pocketBb[3],
            );
            if (far > R * Math.SQRT2 + 0.2 || bboxExpand > R + 0.2) continue;
            const fi = flags.findIndex(
              (f) =>
                f.startsWith("THROUGH FEATURE MERGED WITH POCKET:") &&
                f.includes(fmtPct(cand.farFrac)),
            );
            if (fi >= 0) flags.splice(fi, 1);
            cand.recovered = true;
            notes.push("merged-opening flag consumed (opening expansion is the fillet ring)");
          }
          // Sphere-corner faces read as tapered-wall
          // v-carve candidates at the band floor; the
          // ring owns them, not a V-bit wall.
          let vcarveArtifacts = 0;
          for (let i = flags.length - 1; i >= 0; i--) {
            if (
              flags[i]!.startsWith(
                `vcarve_ambiguous: tapered-wall pocket floor Z ${fmt(zmax - R)}`,
              )
            ) {
              flags.splice(i, 1);
              vcarveArtifacts++;
            }
          }
          if (vcarveArtifacts) {
            notes.push(`${vcarveArtifacts} tapered-wall v-carve artifact(s) at the band floor consumed (sphere corners)`);
          }
        }
        if (bottomPocket) {
          const bands = bottomFeatures.filter(
            (bf) =>
              bf !== bottomPocket && bf.type === "pocket" &&
              Math.abs(bf.depth_mm - R) <= 0.06 &&
              Math.abs(bf.floor_z_mm - (zmin + R)) <= 0.06 &&
              bf.footprint_mm[0] >= ob[0] - 0.15 &&
              bf.footprint_mm[1] >= ob[1] - 0.15 &&
              bf.footprint_mm[2] <= ob[2] + 0.15 &&
              bf.footprint_mm[3] <= ob[3] + 0.15,
          );
          for (const band of bands) {
            const fp = band.footprint_mm;
            const prefix =
              `POCKET NOT FROM TOP (second-side pocket, cavity opens downward): ` +
              `footprint (${fmt(fp[0])},${fmt(fp[1])})..(${fmt(fp[2])},${fmt(fp[3])})`;
            for (let i = flags.length - 1; i >= 0; i--) {
              if (flags[i]!.startsWith(prefix)) flags.splice(i, 1);
            }
            bottomFeatures.splice(bottomFeatures.indexOf(band), 1);
          }
          if (bands.length) {
            notes.push(`${bands.length} bottom band census pocket(s) consumed (fillet band, not second-side pockets)`);
          }
        }
        const measured =
          `${edge === "bottom" ? "bottom " : ""}${isHole ? "hole-edge" : "pocket-top"} roundover R${fmt(R)} mm ` +
          `(${cands.length} fillet face(s)), ` +
          (isHole
            ? `hole D${fmt(hole!.dia)} at (${fmt(hole!.cx)},${fmt(hole!.cy)}), opening D${fmt(hole!.dia + 2 * R)}`
            : `opening ${fmt(ob[2] - ob[0])}x${fmt(ob[3] - ob[1])} mm, pocket outline at the wall`) +
          `, depth ${fmt(depth)} mm, interior clearance ${fmt(clearance)} mm` +
          (notes.length ? `, ${notes.join(", ")}` : "");
        // Coverage: the fillet faces must ring the
        // opening — area vs perimeter x quarter arc; a
        // partial-edge fillet reads far below.
        const expectArea = segsPerimeter(segs) * ((Math.PI / 2) * R);
        const faceArea = cands.reduce((a, c) => a + c.face.area, 0);
        if (!(expectArea > 0) || faceArea < 0.7 * expectArea || faceArea > 1.4 * expectArea) {
          ambiguous(
            `${measured} — fillet face area ${pyFormatFixed(faceArea, 0)} mm2 does not ring the opening contour ` +
              `(perimeter x quarter arc ${pyFormatFixed(expectArea, 0)} mm2) — partial-edge roundover, not flown`,
          );
          continue;
        }
        if (edge === "bottom") {
          // Bottom internal (v428bottominternalroundover):
          // price recorded ball-nose vs radius-bit routes
          // like the outer edge (tool data never invented,
          // preference honoured + named), each route's
          // groove priced against the measured floor /
          // opposite wall. Ball: tip R+rb, groove reaches
          // ball dia past the wall. Form bit: tip at the
          // placement depth, disc reaches dia+shift from
          // the opening (dia+shift-R past the wall), axis
          // locus inset from the opening must form. The
          // SIDE_B layer flies only in a ready flip setup
          // (synthesis strips + names otherwise) — never
          // from side A.
          const feedFor = (dia: number, cribFeed?: number): number =>
            cribFeed ?? Math.min(30, Math.max(8, 5 * dia));
          const perim = segsPerimeter(segs);
          const handRemedy = isHole
            ? "break the edge by hand"
            : "round over with a handheld router";
          let ball: { dia: number; source: string; feed: number } | null = null;
          if (typeof flyCfg.ball_dia_mm === "number") {
            ball = { dia: flyCfg.ball_dia_mm, source: "config", feed: feedFor(flyCfg.ball_dia_mm) };
          } else {
            const cribBalls = (opts.toolCrib?.tools ?? [])
              .filter((t) => t.kind === "ball-nose")
              .sort((x, y) => x.dia_mm - y.dia_mm);
            if (cribBalls.length) {
              const b = cribBalls[0]!;
              ball = {
                dia: b.dia_mm, source: `tool crib ${b.id}`,
                feed: feedFor(b.dia_mm, b.feeds?.feed_mm_s),
              };
            }
          }
          const ballPriced = ball ? roundoverPassCount(R, ball.dia, scallopMm) : null;
          const ballWhy = ball === null
            ? `no ball-nose named in config and none in the tool crib — name one in config ` +
              `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
              `a V-bit cannot fly a radius)`
            : ballPriced === null || ballPriced.passes > 361
              ? `scallop target ${fmt(scallopMm)} mm prices ${ballPriced?.passes ?? "an unusable number of"} passes ` +
                `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`
              : !through && depth < R + ball.dia / 2 - 1e-9
                ? `the ball groove reaches the ${isHole ? "hole bottom" : "pocket floor"}: depth ${fmt(depth)} mm < ` +
                  `R${fmt(R)} + ball radius ${fmt(ball.dia / 2)} mm — use a smaller ball (dia <= ${fmt(2 * Math.max(0, depth - R))} mm) ` +
                  `or ${handRemedy}`
                : clearance <= ball.dia + 1e-9
                  ? `narrow ${isHole ? "hole" : "pocket"}: the ball groove reaches the opposite wall ` +
                    `(interior clearance ${fmt(clearance)} mm <= ball dia ${fmt(ball.dia)} mm) — ` +
                    `use a smaller ball (dia < ${fmt(clearance)} mm) or ${handRemedy}`
                  : expandPocketOutline(segs, poly, -(R + ball.dia / 2)) === null
                    ? `the ball centre locus inset ${fmt(R + ball.dia / 2)} mm from the opening does not form — ` +
                      `use a smaller ball or ${handRemedy}`
                    : null;
          const ballOk = ball !== null && ballWhy === null;
          const ballEst = ballOk
            ? (ballPriced!.passes * Math.max(1,
                perim - 2 * Math.PI * ((R + ball!.dia / 2) * 2 / Math.PI))) / ball!.feed
            : null;
          interface BitCand {
            radius: number; dia: number; source: string; feed: number;
          }
          let bitRecorded: BitCand | null = null;
          if (
            typeof flyCfg.radius_bit_radius_mm === "number" &&
            typeof flyCfg.radius_bit_dia_mm === "number"
          ) {
            bitRecorded = {
              radius: flyCfg.radius_bit_radius_mm,
              dia: flyCfg.radius_bit_dia_mm,
              source: "config",
              feed: feedFor(flyCfg.radius_bit_dia_mm),
            };
          } else {
            const cribBits = (opts.toolCrib?.tools ?? [])
              .filter((t) => t.kind === "radius-bit" && typeof t.radius_mm === "number")
              .map((t) => ({
                radius: t.radius_mm as number,
                dia: t.dia_mm,
                source: `tool crib ${t.id}`,
                feed: feedFor(t.dia_mm, t.feeds?.feed_mm_s),
              }));
            const matching = cribBits
              .filter((b) => Math.abs(b.radius - R) <= radiusTol &&
                roundoverRadiusBitPlacement(R, b.radius, b.dia) !== null)
              .sort((x, y) => x.dia - y.dia);
            bitRecorded = matching[0] ??
              cribBits.sort((x, y) =>
                Math.abs(x.radius - R) - Math.abs(y.radius - R))[0] ??
              null;
          }
          const bitPlace = bitRecorded
            ? roundoverRadiusBitPlacement(R, bitRecorded.radius, bitRecorded.dia)
            : null;
          const bitWhy = bitRecorded === null
            ? `no radius bit named in config and none in the tool crib — name a matching ` +
              `R${fmt(R)} mm radius bit in config roundover.radius_bit_radius_mm/radius_bit_dia_mm ` +
              `or record one in the tool crib (tool data is never invented)`
            : Math.abs(bitRecorded.radius - R) > radiusTol
              ? `recorded radius-bit R${fmt(bitRecorded.radius)} mm dia ${fmt(bitRecorded.dia)} mm ` +
                `from ${bitRecorded.source} does not match measured R${fmt(R)} mm within ` +
                `${fmt(radiusTol)} mm tolerance — radius-bit route not flown`
              : !bitPlace
                ? `recorded radius-bit R${fmt(bitRecorded.radius)} mm dia ${fmt(bitRecorded.dia)} mm ` +
                  `from ${bitRecorded.source} has no positive minor/bearing diameter ` +
                  `(dia must exceed 2*radius) — radius-bit route not flown`
                : !through && depth < bitPlace.tipDepthMm - 1e-9
                  ? `the radius-bit form reaches the ${isHole ? "hole bottom" : "pocket floor"}: depth ${fmt(depth)} mm < ` +
                    `tip depth ${fmt(bitPlace.tipDepthMm)} mm — ${handRemedy}`
                  : clearance < bitRecorded.dia + bitPlace.shiftMm - R - 1e-9
                    ? `narrow ${isHole ? "hole" : "pocket"}: the radius-bit disc reaches the opposite wall ` +
                      `(interior clearance ${fmt(clearance)} mm < disc reach ${fmt(bitRecorded.dia + bitPlace.shiftMm - R)} mm past the wall) — ` +
                      `use a smaller radius bit or ${handRemedy}`
                    : expandPocketOutline(segs, poly, -bitPlace.axisOffsetMm) === null
                      ? `the radius-bit axis locus inset ${fmt(bitPlace.axisOffsetMm)} mm from the opening does not form — ` +
                        `use a smaller radius bit or ${handRemedy}`
                      : null;
          const bit = bitRecorded && bitWhy === null ? bitRecorded : null;
          const bitEst = bit && bitPlace
            ? Math.max(1, perim - 2 * Math.PI * bitPlace.axisOffsetMm) / bit.feed
            : null;
          const prefer = flyCfg.prefer;
          let route: "ball-nose" | "radius-bit" | null = null;
          if (prefer === "radius-bit" && bit) route = "radius-bit";
          else if (prefer === "ball-nose" && ballOk) route = "ball-nose";
          else if (bit && ballOk) {
            route = bitEst! <= ballEst! ? "radius-bit" : "ball-nose";
          } else if (bit) route = "radius-bit";
          else if (ballOk) route = "ball-nose";
          if (route === null) {
            notFlown(measured, `${ballWhy}; ${bitWhy}`);
            continue;
          }
          let layerName = isHole
            ? `ROUNDOVER_HOLE_SIDE_B_R${fmt(R)}`
            : `ROUNDOVER_POCKET_SIDE_B_R${fmt(R)}`;
          if (roundoverDetections.some((d) => d.layerName === layerName)) {
            layerName += `_X${fmt((ob[0] + ob[2]) / 2)}_Y${fmt((ob[1] + ob[3]) / 2)}`;
          }
          const routeChoice = (ballOk && bit) || prefer
            ? {
                ...(ballOk ? {
                  ball_passes: ballPriced!.passes,
                  ball_est_seconds: pyRound(ballEst!, 1),
                } : {}),
                ...(bit ? { radius_bit_est_seconds: pyRound(bitEst!, 1) } : {}),
                ...(prefer ? { prefer } : {}),
              }
            : undefined;
          const sidePhrase =
            `to fly in the side-B setup after the side-B ${isHole ? "drill" : "pocket"} ` +
            `and before the side-B profile (without a ready flip setup it is named not flown at plan); `;
          if (route === "radius-bit") {
            roundoverDetections.push({
              edge: isHole ? "bottom_hole" : "bottom_pocket_top",
              segs, poly, radiusMm: R, route,
              ballDiaMm: 0,
              bitRadiusMm: bit!.radius,
              bitDiaMm: bit!.dia,
              radiusTolMm: radiusTol,
              ...(routeChoice ? { routeChoice } : {}),
              depthMm: bitPlace!.tipDepthMm,
              scallopMm: 0, passes: 1, stepoverMm: 0,
              toolSource: bit!.source,
              layerName,
              internalDepthMm: depth,
              clearanceMm: clearance,
              ...(through ? { through: true } : {}),
            });
            const choiceNote = prefer === "radius-bit"
              ? `config preference roundover.prefer=radius-bit honoured` +
                (ballOk
                  ? ` over the ball-nose route (${ballPriced!.passes} passes, est ${fmt(ballEst!)} s) at est ${fmt(bitEst!)} s cutting (length/feed)`
                  : `; ball-nose route unavailable (${ballWhy})`)
              : ballOk
                ? `chosen over the ball-nose route (${ballPriced!.passes} passes at scallop target ` +
                  `${fmt(scallopMm)} mm, est ${fmt(ballEst!)} s) at est ${fmt(bitEst!)} s cutting (length/feed)`
                : `ball-nose route unavailable (${ballWhy}); est ${fmt(bitEst!)} s cutting (length/feed)`;
            flags.push(
              `roundover_detected: ${measured} — ${layerName} layer proposed with radius-bit ` +
                `R${fmt(bit!.radius)} mm dia ${fmt(bit!.dia)} mm from ${bit!.source}, ` +
                `1 contour pass (axis inset ${fmt(bitPlace!.axisOffsetMm)} mm from the opening, ` +
                `tip ${fmt(bitPlace!.tipDepthMm)} mm above the bottom face), ${choiceNote}, ` +
                sidePhrase +
                `no scallop residual; form-tool groove removal decomposed in sim extra/envelope ` +
                `(opt out with config roundover.fly=false)`,
            );
          } else {
            roundoverDetections.push({
              edge: isHole ? "bottom_hole" : "bottom_pocket_top",
              segs, poly, radiusMm: R, route,
              ballDiaMm: ball!.dia,
              bitRadiusMm: 0, bitDiaMm: 0,
              radiusTolMm: radiusTol,
              ...(routeChoice ? { routeChoice } : {}),
              depthMm: R + ball!.dia / 2,
              scallopMm,
              passes: ballPriced!.passes,
              stepoverMm: ballPriced!.stepoverMm,
              toolSource: ball!.source,
              layerName,
              internalDepthMm: depth,
              clearanceMm: clearance,
              ...(through ? { through: true } : {}),
            });
            const bitNote = bit
              ? prefer === "ball-nose"
                ? ` radius-bit route priced (R${fmt(bit.radius)} mm dia ${fmt(bit.dia)} mm from ` +
                  `${bit.source}, 1 pass, est ${fmt(bitEst!)} s) but config preference ` +
                  `roundover.prefer=ball-nose honoured;`
                : ` radius-bit route priced (R${fmt(bit.radius)} mm dia ${fmt(bit.dia)} mm from ` +
                  `${bit.source}, 1 pass, est ${fmt(bitEst!)} s) but the ball-nose route is ` +
                  `faster at est ${fmt(ballEst!)} s;`
              : bitRecorded
                ? ` ${bitWhy};`
                : prefer === "radius-bit"
                  ? ` config preference roundover.prefer=radius-bit cannot be honoured (${bitWhy});`
                  : "";
            flags.push(
              `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
                `${fmt(ball!.dia)} mm from ${ball!.source}, ${ballPriced!.passes} contour passes at scallop target ` +
                `${fmt(scallopMm)} mm (arc stepover ${fmt(ballPriced!.stepoverMm)} mm), ` +
                `offset inward from the opening, ` +
                sidePhrase +
                `scallop and sharp-corner sphere residual decomposed in sim extra/envelope` +
                bitNote +
                ` (opt out with config roundover.fly=false)`,
            );
          }
          for (const c of cands) roundoverFaces.add(c.face);
          for (const f of bandFaces) roundoverFaces.add(f);
          continue;
        }
        const ball = selectBall();
        if (ball === null) {
          notFlown(
            measured,
            `no ball-nose named in config and none in the tool crib — name one in config ` +
              `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
              `a V-bit cannot fly a radius)`,
          );
          continue;
        }
        const rb = ball.dia / 2;
        if (!through && depth < R + rb - 1e-9) {
          notFlown(
            measured,
            `the ball groove reaches the ${isHole ? "hole bottom" : "pocket floor"}: depth ${fmt(depth)} mm < ` +
              `R${fmt(R)} + ball radius ${fmt(rb)} mm — use a smaller ball (dia <= ${fmt(2 * Math.max(0, depth - R))} mm) ` +
              `or ${isHole ? "break the edge by hand" : "round over with a handheld router"}`,
          );
          continue;
        }
        if (clearance <= ball.dia + 1e-9) {
          notFlown(
            measured,
            `narrow ${isHole ? "hole" : "pocket"}: the ball groove reaches the opposite wall ` +
              `(interior clearance ${fmt(clearance)} mm <= ball dia ${fmt(ball.dia)} mm) — ` +
              `use a smaller ball (dia < ${fmt(clearance)} mm) or ${isHole ? "break the edge by hand" : "round over with a handheld router"}`,
          );
          continue;
        }
        const priced = roundoverPassCount(R, ball.dia, scallopMm);
        if (priced === null || priced.passes > 361) {
          notFlown(
            measured,
            `scallop target ${fmt(scallopMm)} mm prices ${priced?.passes ?? "an unusable number of"} passes ` +
              `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`,
          );
          continue;
        }
        let layerName = isHole
          ? `ROUNDOVER_HOLE_R${fmt(R)}`
          : `ROUNDOVER_POCKET_R${fmt(R)}`;
        if (roundoverDetections.some((d) => d.layerName === layerName)) {
          layerName += `_X${fmt((ob[0] + ob[2]) / 2)}_Y${fmt((ob[1] + ob[3]) / 2)}`;
        }
        roundoverDetections.push({
          edge: kind,
          segs,
          poly,
          radiusMm: R,
          route: "ball-nose",
          ballDiaMm: ball.dia,
          bitRadiusMm: 0,
          bitDiaMm: 0,
          radiusTolMm: radiusTol,
          depthMm: R + ball.dia / 2,
          scallopMm,
          passes: priced.passes,
          stepoverMm: priced.stepoverMm,
          toolSource: ball.source,
          layerName,
          internalDepthMm: depth,
          clearanceMm: clearance,
          ...(through ? { through: true } : {}),
        });
        for (const c of cands) roundoverFaces.add(c.face);
        for (const f of bandFaces) roundoverFaces.add(f);
        flags.push(
          `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
            `${fmt(ball.dia)} mm from ${ball.source}, ${priced.passes} contour passes at scallop target ` +
            `${fmt(scallopMm)} mm (arc stepover ${fmt(priced.stepoverMm)} mm), ` +
            `offset inward from the opening after the ${isHole ? "drill" : "pocket"} and before the profile; ` +
            `scallop and sharp-corner sphere residual decomposed in sim extra/envelope ` +
            `(opt out with config roundover.fly=false)`,
        );
      }
    };
    // ---- pocket floor-fillet + island/boss-top rings
    // (v428pocketfloorfillet): measured against the
    // horizontal face the fillet meets — the pocket
    // floor face (wall = floor outline expanded by R,
    // concave ring inside the wall) or the island top
    // face (wall = top outline expanded by R, convex
    // ring outside the top contour, inside the
    // containing pocket). Runs before the pocket-top
    // census so a corrected pocket outline lets a
    // top+floor part fly both rings, and a flush
    // boss-top ring is claimed before the top inner
    // wire reads it as an internal top edge. Opt-in
    // only; corrections (pocket depth/outline,
    // spurious island-top/tangent pockets, island-wall
    // hole census, suppressed/merged artifacts) stand
    // whether flown or not, where the ring owns them.
    // A flown floor ring rewrites the pocket outline
    // to the wall and claims the fillet faces, so the
    // bull-nose floor-fillet record is never recorded
    // for it (never double-flown); not-flown leaves
    // the floor outline for bull-nose attribution.
    interface RingCand { face: FaceRec; radius: number; sphere?: boolean; centre?: Pt }
    const ringCandOf = (info: NonPrismInfo): RingCand | null => {
      const f = info.face;
      const zSpan = f.bbox.zmax - f.bbox.zmin;
      if (info.kind === "fillet" && typeof info.radius === "number") {
        const horizontalCyl =
          info.axis !== undefined && Math.abs(info.axis[2]!) <= 0.1;
        if (
          (horizontalCyl || info.majorRadius !== undefined) &&
          Math.abs(zSpan - info.radius) <= Math.max(0.1, 0.1 * info.radius)
        ) {
          return { face: f, radius: info.radius };
        }
      } else if (info.kind === "freeform") {
        const sd = kernel.surfaceData(f.handle);
        if (
          sd.kind === "sphere" &&
          Math.abs(zSpan - sd.radius) <= Math.max(0.1, 0.1 * sd.radius)
        ) {
          return { face: f, radius: sd.radius, sphere: true, centre: { x: f.center.x, y: f.center.y } };
        }
      }
      return null;
    };
    // Fillet faces in a z-band whose centre sits just
    // outside an outline (floor ring: outside the floor
    // outline, between it and the wall; island-top:
    // outside the top outline, over the pocket air).
    const collectRing = (
      segs: ClassSeg[], poly: Pt[],
      zLo: number | null, zHi: number | null,
    ): { cands: RingCand[]; bspline: RingCand[] } => {
      // Disposition by centre Z: a concave floor
      // fillet's centre sits in the lower half of its
      // band (floor+R(1-1/sqrt2)); a convex island-top
      // fillet's in the upper half. This separates a
      // real ring from the tangent-strip pockets the
      // other ring's band masquerades as.
      const concave = zLo !== null;
      const cands: RingCand[] = [];
      const bspline: RingCand[] = [];
      for (const info of nonprismInfo) {
        const f = info.face;
        if (outerCandFaces.has(f) || claimedInternal.has(f)) continue;
        if (zLo !== null && Math.abs(f.bbox.zmin - zLo) > 0.06) continue;
        if (zHi !== null && Math.abs(f.bbox.zmax - zHi) > 0.06) continue;
        const cx = f.center.x, cy = f.center.y;
        if (pointInPolygon(cx, cy, poly)) continue;
        const d = distToClassSegs({ x: cx, y: cy }, segs);
        const cand = ringCandOf(info);
        if (cand && (concave
          ? f.center.z > f.bbox.zmin + cand.radius / 2
          : f.center.z < f.bbox.zmax - cand.radius / 2)) {
          continue;
        }
        if (cand) {
          // Quarter-fillet centre sits R/sqrt2 from the
          // outline it rounds (corner sphere centre
          // projection sits R*sqrt2-R from the corner
          // arc — same band).
          if (Math.abs(d - cand.radius / Math.SQRT2) <=
              Math.max(0.35, 0.3 * cand.radius)) {
            cands.push(cand);
          }
        } else if (info.kind === "freeform" && d <= 3.0) {
          const prof = measureBsplineProfile(f, zmin, zmax);
          if (prof.kind === "roundover") {
            bspline.push({ face: f, radius: prof.radius });
          }
        }
      }
      return { cands, bspline };
    };
    const bboxOfPoly = (poly: Pt[]): [number, number, number, number] => [
      Math.min(...poly.map((pt) => pt.x)), Math.min(...poly.map((pt) => pt.y)),
      Math.max(...poly.map((pt) => pt.x)), Math.max(...poly.map((pt) => pt.y)),
    ];
    const bboxNear = (
      a: [number, number, number, number],
      b: [number, number, number, number], tol = 0.15,
    ): boolean => a.every((v, i) => Math.abs(v - b[i]!) <= tol);
    const segSetDist = (aSegs: ClassSeg[], aPoly: Pt[], bSegs: ClassSeg[], bPoly: Pt[]): number => {
      let best = Infinity;
      for (const pt of aPoly) best = Math.min(best, distToClassSegs(pt, bSegs));
      for (const pt of bPoly) best = Math.min(best, distToClassSegs(pt, aSegs));
      return best;
    };
    const uniqueLayerName = (base: string, ob: [number, number, number, number]): string =>
      roundoverDetections.some((d) => d.layerName === base)
        ? `${base}_X${fmt((ob[0] + ob[2]) / 2)}_Y${fmt((ob[1] + ob[3]) / 2)}`
        : base;
    // Shared ring verdicts: uniform radius + coverage.
    // Returns R, or null after naming ambiguous.
    const ringRadius = (
      loc: string, cands: RingCand[], bspline: RingCand[],
      wallSegs: ClassSeg[] | null,
    ): number | null => {
      for (const c of cands) claimedInternal.add(c.face);
      for (const b of bspline) claimedInternal.add(b.face);
      if (bspline.length && cands.length) {
        ambiguous(
          `${loc} fillet mixes circular faces with ${bspline.length} BSpline/non-circular roundover face(s) ` +
            `(measured R${fmt(bspline[0]!.radius)} mm) — the contour is not one circular arc family`,
        );
        return null;
      }
      if (bspline.length) {
        ambiguous(
          `${loc} fillet is a BSpline/non-circular roundover (measured R${fmt(bspline[0]!.radius)} mm, ` +
            `${bspline.length} face(s)) — no circular contour to fly; hand post work stands`,
        );
        return null;
      }
      const radii = cands.map((c) => c.radius);
      if (Math.max(...radii) - Math.min(...radii) > radiusTol) {
        const named = [...new Set(radii.map((r) => fmt(r)))].join("/");
        ambiguous(
          `non-uniform/mixed ${loc} fillet radii R${named} mm on one ring ` +
            `(uniformity tolerance ${fmt(radiusTol)} mm) — one ball-nose contour family cannot fly differing radii`,
        );
        return null;
      }
      const R = radii.reduce((a, b) => a + b, 0) / radii.length;
      if (!(R >= 0.2)) {
        ambiguous(`${loc} fillet R${fmt(R)} mm is below the measurable 0.20 mm floor`);
        return null;
      }
      if (wallSegs === null) {
        ambiguous(
          `${loc} fillet R${fmt(R)} mm: outline expanded by the radius does not form a wall outline ` +
            `(spline/poly contour the roundover offset cannot fly)`,
        );
        return null;
      }
      const expectArea = segsPerimeter(wallSegs) * ((Math.PI / 2) * R);
      const faceArea = cands.reduce((a, c) => a + c.face.area, 0);
      if (!(expectArea > 0) || faceArea < 0.7 * expectArea || faceArea > 1.4 * expectArea) {
        ambiguous(
          `${loc} fillet R${fmt(R)} mm: fillet face area ${pyFormatFixed(faceArea, 0)} mm2 does not ring the wall contour ` +
            `(perimeter x quarter arc ${pyFormatFixed(expectArea, 0)} mm2) — partial-edge roundover, not flown`,
        );
        return null;
      }
      return R;
    };

    // Wall outline from a fillet tangent outline: expand
    // by R, except a corner arc of radius R centred on a
    // sphere corner (sharp plan corner) expands by 0 so
    // adjacent line offsets miter to the sharp wall
    // corner. Plan-corner arcs expand by R.
    const expandRingWall = (
      segs: ClassSeg[], poly: Pt[], radius: number, cands: RingCand[],
    ): { segs: ClassSeg[]; poly: Pt[] } | null => {
      const spheres = cands.filter((c) => c.sphere);
      const dists = segs.map((seg) =>
        seg.kind === "arc" && Math.abs(seg.r - radius) <= 0.05 &&
        spheres.some((c) => seg.c.x >= c.face.bbox.xmin - 0.1 && seg.c.x <= c.face.bbox.xmax + 0.1 && seg.c.y >= c.face.bbox.ymin - 0.1 && seg.c.y <= c.face.bbox.ymax + 0.1)
          ? 0 : radius);
      return expandPocketOutline(segs, poly, dists);
    };
    // ---- partial floor/island spans
    // (v428partialfloorisland): one straight cylinder
    // (+ <=2 sphere corners) or one torus arc covering
    // part of a pocket-floor / island-top / island-base
    // ring is measured from the solid and flown exactly
    // the span; multiple/mixed/ledge forms name
    // ambiguous, short/narrow/no-ball/ball-too-big name
    // not-flown with the binding remedy. The span record
    // is the single definition generator/sim validate.
    const infoOfFace = (f: FaceRec) =>
      nonprismInfo.find((i) => i.face === f);
    const rayClearance = (
      origin: Pt, dir: Pt, polys: Pt[][],
    ): number => {
      let best = Infinity;
      for (const poly of polys) {
        for (let i = 0; i < poly.length; i++) {
          const a = poly[i]!;
          const b = poly[(i + 1) % poly.length]!;
          const ex = b.x - a.x, ey = b.y - a.y;
          const den = dir.x * ey - dir.y * ex;
          if (Math.abs(den) < 1e-12) continue;
          const t = ((a.x - origin.x) * ey - (a.y - origin.y) * ex) / den;
          const u = ((a.x - origin.x) * dir.y - (a.y - origin.y) * dir.x) / den;
          if (t > 0.05 && u >= -1e-9 && u <= 1 + 1e-9 && t < best) best = t;
        }
      }
      return Number.isFinite(best) ? best : 100;
    };
    // Face-wire anchor (v428facewireanchor): a pocket
    // floor / island top with rounded plan corners
    // arrives as coplanar census fragments split by
    // boolean seams at the corners, so the fragment
    // outline the census hands the span measurement
    // is a strip, not the face boundary (clearance
    // reads the seam, the wall segment wins the
    // tangent search and terminates in the plan-
    // corner arc). Merge the connected coplanar
    // fragments at the anchor Z by cancelling shared
    // seam segments (interior edges appear twice,
    // boundary edges once) and chaining what remains
    // into the face boundary loop(s): outer loop is
    // the anchor, inner loops are obstructions /
    // island outlines. A single-fragment face is
    // already its face wire — return null and the
    // census anchor stands byte-identical.
    interface FaceWireLoop { segs: ClassSeg[]; poly: Pt[] }
    interface FaceWire {
      fragments: PocketRec[];
      outer: FaceWireLoop;
      inners: FaceWireLoop[];
    }
    const faceWireSegKey = (sg: ClassSeg): string => {
      const r3 = (v: number): string => pyRound(v, 3).toFixed(3);
      const ptKey = (pt: Pt): string => `${r3(pt.x)},${r3(pt.y)}`;
      if (sg.kind === "line") {
        return `L:${[ptKey(sg.p1), ptKey(sg.p2)].sort().join("|")}`;
      }
      if (sg.kind === "arc") {
        const ends = segEnds(sg).map(ptKey).sort().join("|");
        const sweep = pyMod(sg.a1 - sg.a0, 360) || 360;
        return `A:${ptKey(sg.c)}|${r3(sg.r)}|${ends}|${r3(sweep)}`;
      }
      if (sg.kind === "circle") return `C:${ptKey(sg.c)}|${r3(sg.r)}`;
      const fwd = sg.pts.map(ptKey).join("|");
      const rev = [...sg.pts].reverse().map(ptKey).join("|");
      return `P:${fwd < rev ? fwd : rev}`;
    };
    // Adopted face wires, by fragment: once a flown
    // span rewrites the kept record to the wall/top
    // outline, recomputing the component from the
    // rewritten outline would cancel the true
    // boundary against the fragments and leave seam
    // loops — later anchors (island-base clearance,
    // island-top containing floor) read the stored
    // wire instead.
    const adoptedWires = new Map<PocketRec, FaceWire>();
    const faceWireOf = (seed: PocketRec): FaceWire | null => {
      const adopted = adoptedWires.get(seed);
      if (adopted) return adopted;
      const pool = pockets.filter((q) =>
        Math.abs(q.z - seed.z) <= 0.06 && q.poly.length &&
        !q.segs.some((sg) => sg.kind === "poly") &&
        !q.inner.some((w) => w.some((sg) => sg.kind === "poly")));
      if (!pool.includes(seed)) return null;
      const keysOf = new Map<PocketRec, Set<string>>();
      for (const q of pool) {
        keysOf.set(q, new Set(
          [...q.segs, ...q.inner.flat()].map(faceWireSegKey)));
      }
      const fragments: PocketRec[] = [seed];
      const inComponent = new Set<PocketRec>([seed]);
      for (let i = 0; i < fragments.length; i++) {
        const mine = keysOf.get(fragments[i]!)!;
        for (const q of pool) {
          if (inComponent.has(q)) continue;
          if ([...keysOf.get(q)!].some((k) => mine.has(k))) {
            inComponent.add(q);
            fragments.push(q);
          }
        }
      }
      if (fragments.length < 2) return null;
      const byKey = new Map<string, ClassSeg[]>();
      for (const q of fragments) {
        for (const sg of [...q.segs, ...q.inner.flat()]) {
          const key = faceWireSegKey(sg);
          const list = byKey.get(key) ?? [];
          list.push(sg);
          byKey.set(key, list);
        }
      }
      const remaining: ClassSeg[] = [];
      for (const list of byKey.values()) {
        if (list.length % 2 === 1) remaining.push(list[0]!);
      }
      if (remaining.length < 3) return null;
      // Chain the boundary segments into closed loops
      // by shared endpoints, orienting lines along the
      // traversal so the sampled polygon is coherent.
      const loops: FaceWireLoop[] = [];
      const unused = new Set<ClassSeg>(remaining);
      const nearPt = (a: Pt, b: Pt): boolean =>
        Math.hypot(a.x - b.x, a.y - b.y) <= 0.15;
      while (unused.size) {
        const first = [...unused][0]!;
        unused.delete(first);
        if (first.kind === "circle") {
          const poly = Array.from({ length: 64 }, (_, i) => ({
            x: first.c.x + first.r * Math.cos((i / 64) * 2 * Math.PI),
            y: first.c.y + first.r * Math.sin((i / 64) * 2 * Math.PI),
          }));
          loops.push({ segs: [first], poly });
          continue;
        }
        const segs: ClassSeg[] = [];
        const poly: Pt[] = [];
        let entry = segEnds(first)[0];
        const start = entry;
        let cur: ClassSeg | null = first;
        let closed = false;
        while (cur) {
          const [e0, e1] = segEnds(cur);
          const forward = nearPt(entry, e0) || !nearPt(entry, e1);
          const exit = forward ? e1 : e0;
          if (cur.kind === "line") {
            segs.push(forward ? cur : { kind: "line", p1: cur.p2, p2: cur.p1 });
            poly.push(forward ? cur.p1 : cur.p2);
          } else if (cur.kind === "arc") {
            segs.push(cur);
            const ext = pyMod(cur.a1 - cur.a0, 360) || 360;
            for (let k = 0; k < 8; k++) {
              const frac = forward ? k / 8 : 1 - k / 8;
              const a = (cur.a0 + ext * frac) * Math.PI / 180;
              poly.push({
                x: cur.c.x + cur.r * Math.cos(a),
                y: cur.c.y + cur.r * Math.sin(a),
              });
            }
          } else if (cur.kind === "poly") {
            const pts = forward ? cur.pts : [...cur.pts].reverse();
            segs.push({ kind: "poly", pts });
            poly.push(...pts.slice(0, -1));
          } else {
            segs.push(cur);
          }
          entry = exit;
          if (nearPt(entry, start) && segs.length >= 2) {
            closed = true;
            break;
          }
          cur = null;
          for (const cand of unused) {
            const [c0, c1] = segEnds(cand);
            if (nearPt(entry, c0) || nearPt(entry, c1)) {
              cur = cand;
              unused.delete(cand);
              break;
            }
          }
        }
        if (!closed || segs.length < 3 || poly.length < 3) return null;
        loops.push({ segs, poly });
      }
      if (!loops.length) return null;
      // Canonicalise: seam intersections split boundary
      // lines into collinear pieces (the tangent line
      // arrives in three pieces); merge adjacent
      // collinear lines so the span measurement sees
      // one tangent segment with step terminations,
      // not collinear neighbours.
      for (const loop of loops) {
        let merged = true;
        while (merged && loop.segs.length > 3) {
          merged = false;
          for (let i = 0; i < loop.segs.length; i++) {
            const a = loop.segs[i]!;
            const b = loop.segs[(i + 1) % loop.segs.length]!;
            if (a.kind !== "line" || b.kind !== "line") continue;
            if (!nearPt(a.p2, b.p1)) continue;
            const dax = a.p2.x - a.p1.x, day = a.p2.y - a.p1.y;
            const dbx = b.p2.x - b.p1.x, dby = b.p2.y - b.p1.y;
            const la = Math.hypot(dax, day), lb = Math.hypot(dbx, dby);
            if (!(la > 0) || !(lb > 0)) continue;
            if (Math.abs((dax * dby - day * dbx) / (la * lb)) > 0.001) continue;
            if ((dax * dbx + day * dby) / (la * lb) < 0.999) continue;
            loop.segs.splice(i, 1, { kind: "line", p1: a.p1, p2: b.p2 });
            loop.segs.splice((i + 1) % loop.segs.length, 1);
            merged = true;
            break;
          }
        }
      }
      loops.sort((a, b) =>
        Math.abs(polyArea(b.poly)) - Math.abs(polyArea(a.poly)));
      return { fragments, outer: loops[0]!, inners: loops.slice(1) };
    };
    // A flown face-wire span adopts the whole face:
    // sibling fragments are suppressed (one pocket /
    // clearing outline stands, rewritten by the
    // caller) and their children reparent to the
    // kept record so depends_on / island ownership
    // still resolve.
    const adoptFaceWire = (wire: FaceWire, keep: PocketRec): void => {
      for (const q of wire.fragments) {
        adoptedWires.set(q, wire);
        if (q !== keep) q.suppressed = true;
      }
      for (const q of pockets) {
        if (q.parent && q.parent !== keep &&
            wire.fragments.includes(q.parent)) {
          q.parent = keep;
        }
      }
    };
    // Mixed radii at partial coverage on one face-
    // wire ring: named ambiguous at component level,
    // never flown one fragment at a time.
    const mixedPartialWhy = (
      loc: string, cands: RingCand[], anchorSegs: ClassSeg[],
    ): string | null => {
      if (cands.length < 2) return null;
      const radii = cands.map((c) => c.radius);
      if (Math.max(...radii) - Math.min(...radii) <= radiusTol) return null;
      const rGuess = radii.reduce((a, b) => a + b, 0) / radii.length;
      const expectArea = segsPerimeter(anchorSegs) * ((Math.PI / 2) * rGuess);
      const faceArea = cands.reduce((a, c) => a + c.face.area, 0);
      if (!(expectArea > 0) || faceArea >= 0.7 * expectArea) return null;
      const named = [...new Set(radii.map((r) => fmt(r)))].join("/");
      return `non-uniform/mixed ${loc} fillet radii R${named} mm on one ring ` +
        `(uniformity tolerance ${fmt(radiusTol)} mm) — mixed partial spans are not flown; hand post work stands`;
    };
    interface PartialMeasure {
      span: PartialRoundoverSpan;
      wallSegs: ClassSeg[];
      wallPoly: Pt[];
    }
    const measureStraightPartial = (
      loc: string,
      edge: "pocket_floor" | "island_base" | "island_top",
      anchorSegs: ClassSeg[], anchorPoly: Pt[],
      cyl: RingCand, spheres: RingCand[], R: number,
    ): PartialMeasure | { why: string } => {
      const info = infoOfFace(cyl.face);
      const ax = info?.axis;
      const axLen = ax ? Math.hypot(ax[0]!, ax[1]!) : 0;
      if (!ax || axLen < 0.5) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: cylinder axis does not measure a straight span — not flown` };
      }
      const ux0 = ax[0]! / axLen, uy0 = ax[1]! / axLen;
      const fb = cyl.face.bbox;
      const fcx = (fb.xmin + fb.xmax) / 2, fcy = (fb.ymin + fb.ymax) / 2;
      // Tangent segment on the anchor outline: parallel
      // to the cylinder axis, R/2 from the fillet face
      // centre, overlapping the face along the axis.
      let tangentIdx = -1;
      let bestErr = Infinity;
      let bestTangentErr = Infinity;
      const collinearNeighbour = (idx: number, pt: Pt): boolean =>
        anchorSegs.some((other, k) => {
          if (k === idx || other.kind !== "line") return false;
          const sharesPt = [other.p1, other.p2].some((q) =>
            Math.hypot(q.x - pt.x, q.y - pt.y) <= 0.15);
          if (!sharesPt) return false;
          const dx = other.p2.x - other.p1.x, dy = other.p2.y - other.p1.y;
          const len = Math.hypot(dx, dy);
          return len > 0 && Math.abs((dx * ux0 + dy * uy0) / len) > 0.98;
        });
      // A plan-corner arc neighbour (rounded plan
      // corners, v428facewireanchor) marks the wall
      // segment, not the tangent segment: the tangent
      // segment's neighbours step away from it, the
      // wall segment runs into the corner arcs. The
      // two mirror at R/2 either side of the face
      // centre with equal length on a full-side span,
      // so the arc neighbour breaks the tie.
      const arcNeighbour = (idx: number, pt: Pt): boolean =>
        anchorSegs.some((other, k) => {
          if (k === idx || other.kind !== "arc") return false;
          if (Math.abs(other.r - R) <= 0.1) return false;
          return segEnds(other).some((q) =>
            Math.hypot(q.x - pt.x, q.y - pt.y) <= 0.15);
        });
      anchorSegs.forEach((sg, i) => {
        if (sg.kind !== "line") return;
        const dx = sg.p2.x - sg.p1.x, dy = sg.p2.y - sg.p1.y;
        const len = Math.hypot(dx, dy);
        if (len < 1) return;
        if (Math.abs((dx * uy0 - dy * ux0) / len) > 0.02) return;
        const mx = (sg.p1.x + sg.p2.x) / 2, my = (sg.p1.y + sg.p2.y) / 2;
        const err = Math.abs(Math.hypot(mx - fcx, my - fcy) - R / 2);
        const overlap = Math.min(
          Math.max(sg.p1.x * ux0 + sg.p1.y * uy0, sg.p2.x * ux0 + sg.p2.y * uy0),
          Math.max(fb.xmin * ux0 + fb.ymin * uy0, fb.xmax * ux0 + fb.ymax * uy0,
            fb.xmin * ux0 + fb.ymax * uy0, fb.xmax * ux0 + fb.ymin * uy0),
        ) - Math.max(
          Math.min(sg.p1.x * ux0 + sg.p1.y * uy0, sg.p2.x * ux0 + sg.p2.y * uy0),
          Math.min(fb.xmin * ux0 + fb.ymin * uy0, fb.xmax * ux0 + fb.ymax * uy0,
            fb.xmin * ux0 + fb.ymax * uy0, fb.xmax * ux0 + fb.ymin * uy0),
        );
        if (overlap < 0.5 * len) return;
        // The wall segment mirrors the tangent segment
        // at R/2 on the other side of the face centre;
        // its neighbours run collinear along the wall,
        // the tangent segment's neighbours step/corner
        // away. Prefer the clean-termination segment,
        // then the longer one (split tangent outlines).
        const penalty =
          (collinearNeighbour(i, sg.p1) ? 10 : 0) +
          (collinearNeighbour(i, sg.p2) ? 10 : 0) +
          (arcNeighbour(i, sg.p1) ? 5 : 0) +
          (arcNeighbour(i, sg.p2) ? 5 : 0);
        const score = Math.floor(err / 0.35) * 100 + penalty - len * 0.001;
        if (score < bestErr) { bestErr = score; bestTangentErr = err; tangentIdx = i; }
      });
      if (tangentIdx < 0 || bestTangentErr > 0.35) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: no anchor contour segment measures the straight span (ledge/blend termination or another feature moves the outline) — not flown` };
      }
      const tangent = anchorSegs[tangentIdx] as { kind: "line"; p1: Pt; p2: Pt };
      const nSegs = anchorSegs.length;
      const segStartPt = (sg: ClassSeg): Pt | null =>
        sg.kind === "line" ? sg.p1 : null;
      const segEndPt = (sg: ClassSeg): Pt | null =>
        sg.kind === "line" ? sg.p2 : null;
      const shares = (sg: ClassSeg, pt: Pt): boolean => {
        const pts: Pt[] = [];
        if (sg.kind === "line") pts.push(sg.p1, sg.p2);
        else if (sg.kind === "arc") {
          for (const a of [sg.a0, sg.a1]) {
            pts.push({ x: sg.c.x + sg.r * Math.cos(a * Math.PI / 180),
              y: sg.c.y + sg.r * Math.sin(a * Math.PI / 180) });
          }
        }
        return pts.some((q) => Math.hypot(q.x - pt.x, q.y - pt.y) <= 0.15);
      };
      const neighbourAt = (pt: Pt): { sg: ClassSeg; idx: number } | null => {
        // Sphere-corner arc: its centre IS the tangent
        // segment endpoint (the arc endpoints sit R
        // away on the wall/tangent lines).
        for (let k = 0; k < nSegs; k++) {
          if (k === tangentIdx) continue;
          const sg = anchorSegs[k]!;
          if (sg.kind === "arc" && Math.abs(sg.r - R) <= 0.1 &&
              Math.hypot(sg.c.x - pt.x, sg.c.y - pt.y) <= 0.15) {
            return { sg, idx: k };
          }
        }
        for (let k = 0; k < nSegs; k++) {
          if (k === tangentIdx) continue;
          if (shares(anchorSegs[k]!, pt)) return { sg: anchorSegs[k]!, idx: k };
        }
        return null;
      };
      let e1t = tangent.p1, e2t = tangent.p2;
      let nb1 = neighbourAt(e1t), nb2 = neighbourAt(e2t);
      let ux = e2t.x - e1t.x, uy = e2t.y - e1t.y;
      const tangentLen = Math.hypot(ux, uy);
      ux /= tangentLen; uy /= tangentLen;
      if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) {
        [e1t, e2t] = [e2t, e1t];
        [nb1, nb2] = [nb2, nb1];
        ux = -ux; uy = -uy;
      }
      const terminationAt = (
        nb: { sg: ClassSeg; idx: number } | null, pt: Pt,
      ): string | { why: string } => {
        if (!nb) {
          return { why: `partial ${loc} fillet R${fmt(R)} mm: span termination does not measure on the anchor contour (ledge/blend termination) — not flown` };
        }
        const sg = nb.sg;
        if (sg.kind === "arc") {
          if (Math.abs(sg.r - R) <= 0.1) return "corner";
          return { why: `partial ${loc} fillet R${fmt(R)} mm: span terminates in an arc of R${fmt(sg.r)} mm, not the fillet radius (blend termination) — not flown` };
        }
        if (sg.kind !== "line") {
          return { why: `partial ${loc} fillet R${fmt(R)} mm: span termination is a spline/poly segment (ledge/blend termination) — not flown` };
        }
        const dx = sg.p2.x - sg.p1.x, dy = sg.p2.y - sg.p1.y;
        const len = Math.hypot(dx, dy);
        const dot = len > 0 ? Math.abs((dx * ux + dy * uy) / len) : 1;
        if (dot > 0.98) {
          // Collinear tangent-line piece over a sphere
          // corner: the span terminates at the corner.
          const sphereNear = spheres.some((c) =>
            Math.hypot((c.face.bbox.xmin + c.face.bbox.xmax) / 2 - pt.x,
              (c.face.bbox.ymin + c.face.bbox.ymax) / 2 - pt.y) <= R + 0.5);
          if (len <= R + 0.35 && sphereNear) return "corner";
          return { why: `partial ${loc} fillet R${fmt(R)} mm: span runs into a collinear contour segment (ledge/blend termination the span cannot bound) — not flown` };
        }
        if (dot > 0.05) {
          return { why: `partial ${loc} fillet R${fmt(R)} mm: span terminates in a diagonal ledge face (ledge/blend termination) — not flown; hand post work stands` };
        }
        if (len <= R + 0.35) return "step";
        const sphereNear = spheres.some((c) =>
          Math.hypot((c.face.bbox.xmin + c.face.bbox.xmax) / 2 - pt.x,
            (c.face.bbox.ymin + c.face.bbox.ymax) / 2 - pt.y) <= R + 0.5);
        return sphereNear ? "corner" : "step";
      };
      const term1 = terminationAt(nb1, e1t);
      const term2 = terminationAt(nb2, e2t);
      if (typeof term1 !== "string") return term1;
      if (typeof term2 !== "string") return term2;
      const corners = [term1, term2].filter((t) => t === "corner").length;
      if (spheres.length !== corners) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: ${spheres.length} sphere corner face(s) against ${corners} corner termination(s) — the span does not measure cleanly (blend termination) — not flown` };
      }
      // Groove normal: island-top tangent segment IS
      // the span contour (centre groove-side); floor/
      // base tangent segment sits R groove-side of the
      // wall contour (centre back toward the wall).
      let nx = -uy, ny = ux;
      const tmx = (e1t.x + e2t.x) / 2, tmy = (e1t.y + e2t.y) / 2;
      const towardCentre = (fcx - tmx) * nx + (fcy - tmy) * ny > 0;
      if (towardCentre !== (edge === "island_top")) { nx = -nx; ny = -ny; }
      const endpoint = (pt: Pt, term: string, side: 1 | -1): Pt => {
        if (edge === "island_top") return { x: pt.x, y: pt.y };
        const along = term === "corner" && edge === "pocket_floor"
          ? side * R
          : 0;
        return {
          x: pt.x - nx * R + ux * along,
          y: pt.y - ny * R + uy * along,
        };
      };
      const e1 = endpoint(e1t, term1, -1);
      const e2 = endpoint(e2t, term2, 1);
      const spanLen = Math.hypot(e2.x - e1.x, e2.y - e1.y);
      // Wall contour by chain surgery: the anchor chain
      // through the fillet band (tangent segment, step
      // lines, sphere-corner tangent pieces) is replaced
      // by the straight wall segment between the span
      // endpoints; the sharp remainder chain stands.
      const removed = new Set<number>([tangentIdx]);
      const projOf = (pt: Pt): number => pt.x * ux + pt.y * uy;
      const pMin = Math.min(projOf(e1), projOf(e2));
      const pMax = Math.max(projOf(e1), projOf(e2));
      for (const dir of [-1, 1] as const) {
        const term = dir < 0 ? term1 : term2;
        // Chain direction vs canonical span direction:
        // tangent segment may run either way in the chain.
        const chainSide = (tangent.p2.x - tangent.p1.x) * ux +
          (tangent.p2.y - tangent.p1.y) * uy > 0 ? dir : -dir;
        const sideTerm = chainSide < 0 ? term1 : term2;
        void term;
        let idx = tangentIdx;
        for (let guard = 0; guard < nSegs; guard++) {
          idx = ((idx + dir) % nSegs + nSegs) % nSegs;
          if (removed.has(idx)) break;
          const sg = anchorSegs[idx]!;
          if (sg.kind !== "line") break;
          const band = [sg.p1, sg.p2].map((pt) =>
            (pt.x - tmx) * nx + (pt.y - tmy) * ny);
          if (!band.every((c) => c >= -R - 0.1 && c <= 0.1)) break;
          const projs = [projOf(sg.p1), projOf(sg.p2)];
          const onWallLine = band.every((c) => Math.abs(c + R) <= 0.1);
          const outsideSpan =
            Math.max(...projs) <= pMin + 0.1 || Math.min(...projs) >= pMax - 0.1;
          if (onWallLine && outsideSpan &&
              !(edge === "island_base" && sideTerm === "corner")) break;
          removed.add(idx);
        }
      }
      const wallSeg: ClassSeg = Math.hypot(tangent.p1.x - e1.x, tangent.p1.y - e1.y) <=
          Math.hypot(tangent.p1.x - e2.x, tangent.p1.y - e2.y)
        ? { kind: "line", p1: e1, p2: e2 }
        : { kind: "line", p1: e2, p2: e1 };
      let wallSegs: ClassSeg[] = [];
      anchorSegs.forEach((sg, i) => {
        if (i === tangentIdx) wallSegs.push(wallSeg);
        else if (!removed.has(i)) wallSegs.push(sg);
      });
      // Kept neighbours meeting the wall segment at a
      // corner extend to the span endpoint (floor west
      // wall stops at the tangent line, R short).
      wallSegs = wallSegs.map((sg) => {
        if (sg.kind !== "line" || sg === wallSeg) return sg;
        const fix = (pt: Pt): Pt => {
          for (const e of [e1, e2]) {
            const d = Math.hypot(pt.x - e.x, pt.y - e.y);
            if (d > 0.01 && d <= R + 0.15) return e;
          }
          return pt;
        };
        return { kind: "line", p1: fix(sg.p1), p2: fix(sg.p2) };
      });
      const wallPoly: Pt[] = [];
      // Sample arcs from the traversal entry end: an
      // arc's stored angles name the CCW span, which
      // may run against the chain direction (rounded
      // plan corners) — sampling a0-first regardless
      // chords across the interior and corrupts the
      // clearance ray / containment polygon.
      let prevExit: Pt | null = null;
      for (const sg of wallSegs) {
        if (sg.kind === "line") {
          wallPoly.push(sg.p1);
          prevExit = sg.p2;
        } else if (sg.kind === "arc") {
          const ext = ((sg.a1 - sg.a0) % 360 + 360) % 360 || 360;
          const [a0Pt, a1Pt] = segEnds(sg);
          const forward: boolean = prevExit === null ||
            Math.hypot(prevExit.x - a0Pt.x, prevExit.y - a0Pt.y) <=
            Math.hypot(prevExit.x - a1Pt.x, prevExit.y - a1Pt.y);
          for (let k = 0; k < 8; k++) {
            const frac = forward ? k / 8 : 1 - k / 8;
            const a = (sg.a0 + ext * frac) * Math.PI / 180;
            wallPoly.push({ x: sg.c.x + sg.r * Math.cos(a), y: sg.c.y + sg.r * Math.sin(a) });
          }
          prevExit = forward ? a1Pt : a0Pt;
        }
      }
      if (wallSegs.length < 3 || wallPoly.length < 3) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: span boundary does not form a wall outline — not flown` };
      }
      const contourSegs = edge === "island_top" ? anchorSegs : wallSegs;
      for (const e of [e1, e2]) {
        if (distToClassSegs(e, contourSegs) > 0.2) {
          return { why: `partial ${loc} fillet R${fmt(R)} mm: measured span endpoint (${fmt(e.x)},${fmt(e.y)}) does not lie on the wall contour — not flown` };
        }
      }
      const roundPt = (pt: Pt): [number, number] =>
        [pyRound(pt.x, 3), pyRound(pt.y, 3)];
      return {
        span: {
          kind: "straight",
          span_length_mm: pyRound(spanLen, 3),
          endpoints_mm: [roundPt(e1), roundPt(e2)],
          normal_mm: [pyRound(nx, 6) + 0, pyRound(ny, 6) + 0],
          termination: [term1, term2],
        },
        wallSegs,
        wallPoly,
      };
    };
    const measureArcPartial = (
      loc: string, info: NonPrismInfo, R: number,
      contourR: number, wallR: number,
    ): { span: PartialRoundoverSpan; centre: Pt } | { why: string } => {
      const major = info.majorRadius!;
      const wire = wireSegments(kernel, info.face.outer);
      const arcs = wire.filter((sg) => sg.kind === "arc" || sg.kind === "circle");
      if (!arcs.length) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: torus face wire carries no arc measuring the span — not flown` };
      }
      const centre = (arcs.reduce((a, b) =>
        ((b as { r: number }).r > (a as { r: number }).r ? b : a)) as { c: Pt }).c;
      let sweep = 0;
      let start = 0;
      for (const sg of arcs) {
        if (sg.kind === "circle") { sweep = 360; continue; }
        if (sg.kind !== "arc") continue;
        if (Math.hypot(sg.c.x - centre.x, sg.c.y - centre.y) > 0.15) continue;
        const ext = ((sg.a1 - sg.a0) % 360 + 360) % 360 || 360;
        if (ext > sweep) { sweep = ext; start = ((sg.a0 % 360) + 360) % 360; }
      }
      if (!(sweep > 0) || sweep >= 330) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: torus sweep ${fmt(sweep)} deg does not measure a partial span — not flown` };
      }
      const lines = wire.filter((sg) => sg.kind === "line");
      const radialLines = lines.filter((sg) => {
        if (sg.kind !== "line") return false;
        const mx = (sg.p1.x + sg.p2.x) / 2 - centre.x;
        const my = (sg.p1.y + sg.p2.y) / 2 - centre.y;
        const ml = Math.hypot(mx, my) || 1;
        const dx = sg.p2.x - sg.p1.x, dy = sg.p2.y - sg.p1.y;
        const dl = Math.hypot(dx, dy) || 1;
        return Math.abs((dx * mx + dy * my) / (dl * ml)) > 0.9 &&
          Math.abs(dl - R) <= 0.35;
      });
      // Flat radial termination faces project to plan
      // arcs of radius R centred on the tangent circle.
      const radialArcs = wire.filter((sg) =>
        sg.kind === "arc" && Math.abs(sg.r - R) <= 0.1 &&
        Math.abs(Math.hypot(sg.c.x - centre.x, sg.c.y - centre.y) - major) <= R);
      if (radialLines.length + radialArcs.length < 2) {
        return { why: `partial ${loc} fillet R${fmt(R)} mm: torus span terminations are not flat radial faces (ledge/blend termination) — not flown` };
      }
      const end = start + sweep;
      const ptAt = (deg: number): [number, number] => [
        pyRound(centre.x + contourR * Math.cos(deg * Math.PI / 180), 3),
        pyRound(centre.y + contourR * Math.sin(deg * Math.PI / 180), 3),
      ];
      return {
        centre,
        span: {
          kind: "arc",
          span_length_mm: pyRound(contourR * sweep * Math.PI / 180, 3),
          endpoints_mm: [ptAt(start), ptAt(end)],
          termination: ["flat", "flat"],
          centre_mm: [pyRound(centre.x, 3), pyRound(centre.y, 3)],
          contour_radius_mm: pyRound(contourR, 3),
          wall_radius_mm: pyRound(wallR, 3),
          start_angle_deg: pyRound(start, 3),
          end_angle_deg: pyRound(end % 360, 3),
          sweep_deg: pyRound(sweep, 3),
          ccw: true,
        },
      };
    };
    // Shared partial-span disposition: ball gates (no
    // recorded ball / ball too big / narrow clearance /
    // island groove reaches floor / short span / pass
    // pricing), detection + flag. Corrections and the
    // outline rewrite stay with the caller; returns
    // whether the span flies.
    const disposePartialSpan = (args: {
      edge: "pocket_floor" | "island_base" | "island_top";
      loc: string;
      R: number;
      span: PartialRoundoverSpan;
      segs: ClassSeg[];
      poly: Pt[];
      cands: RingCand[];
      measured: string;
      clearance: number;
      heightMm: number;
      startDepthMm: number;
      floorZMm: number;
      layerBase: string;
      pocketRef?: PocketRec;
    }): boolean => {
      const { edge, loc, R, span, measured, clearance } = args;
      const concave = edge !== "island_top";
      const ball = selectBall();
      if (ball === null) {
        const bitNote =
          typeof flyCfg.radius_bit_radius_mm === "number" ||
          typeof flyCfg.radius_bit_dia_mm === "number"
            ? `; radius-bit route refused by name — partial-span entry/exit ` +
              `feathering needs a ball-nose, never a radius bit`
            : "";
        notFlown(measured,
          `no ball-nose named in config and none in the tool crib — name one in config ` +
            `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
            `a V-bit cannot fly a radius)${bitNote}`);
        return false;
      }
      const rb = ball.dia / 2;
      if (concave && rb > R + 1e-9) {
        notFlown(measured,
          `ball dia ${fmt(ball.dia)} mm does not fit the concave ${loc} fillet R${fmt(R)} mm — ` +
            `use a smaller ball (dia <= ${fmt(2 * R)} mm) or finish the fillet by hand`);
        return false;
      }
      if (!concave && args.heightMm < R + rb - 1e-9) {
        notFlown(measured,
          `the ball groove reaches the pocket floor: island height ${fmt(args.heightMm)} mm < ` +
            `R${fmt(R)} + ball radius ${fmt(rb)} mm — use a smaller ball ` +
            `(dia <= ${fmt(2 * Math.max(0, args.heightMm - R))} mm) or round over by hand`);
        return false;
      }
      if (concave && clearance < R + rb - 1e-9) {
        notFlown(measured,
          `narrow clearance: the ball groove reaches the opposite wall/island obstruction ` +
            `(clearance run ${fmt(clearance)} mm < R${fmt(R)} + ball radius ${fmt(rb)} mm) — ` +
            `use a smaller ball (dia <= ${fmt(2 * Math.max(0, clearance - R))} mm) or finish the fillet by hand`);
        return false;
      }
      if (!concave && clearance <= ball.dia + 1e-9) {
        notFlown(measured,
          `narrow island-to-pocket-wall gap: the ball groove reaches the pocket wall ` +
            `(clearance ${fmt(clearance)} mm <= ball dia ${fmt(ball.dia)} mm) — ` +
            `use a smaller ball (dia < ${fmt(clearance)} mm) or round over by hand`);
        return false;
      }
      const minSpan = partialRoundoverMinSpanMm({ radiusMm: R, ballDiaMm: ball.dia });
      if (span.span_length_mm < minSpan - 1e-9) {
        notFlown(measured,
          `span ${fmt(span.span_length_mm)} mm is too short for both feather zones ` +
            `(needs >= ${fmt(minSpan)} mm = 2x(R + ball radius)) — short span, round over by hand`);
        return false;
      }
      const priced = concave
        ? pocketFloorPassCount(R, ball.dia, scallopMm)
        : roundoverPassCount(R, ball.dia, scallopMm);
      if (priced === null || priced.passes > 361) {
        notFlown(measured,
          `scallop target ${fmt(scallopMm)} mm prices ${priced?.passes ?? "an unusable number of"} passes ` +
            `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`);
        return false;
      }
      const wallBbox = segsBbox(args.segs);
      const layerName = uniqueLayerName(args.layerBase, wallBbox);
      roundoverDetections.push({
        edge,
        segs: args.segs,
        poly: args.poly,
        radiusMm: R,
        route: "ball-nose",
        ballDiaMm: ball.dia,
        bitRadiusMm: 0,
        bitDiaMm: 0,
        radiusTolMm: radiusTol,
        depthMm: concave ? R : R + rb,
        startDepthMm: args.startDepthMm,
        floorZMm: args.floorZMm,
        scallopMm,
        passes: priced.passes,
        stepoverMm: priced.stepoverMm,
        toolSource: ball.source,
        layerName,
        internalDepthMm: args.heightMm,
        clearanceMm: clearance,
        partial: span,
        ...(args.pocketRef ? { pocketRef: args.pocketRef } : {}),
      });
      for (const c of args.cands) roundoverFaces.add(c.face);
      flags.push(
        `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
          `${fmt(ball.dia)} mm from ${ball.source}, ${priced.passes} contour passes at scallop target ` +
          `${fmt(scallopMm)} mm (arc stepover ${fmt(priced.stepoverMm)} mm), ` +
          `partial ${span.kind} span ${fmt(span.span_length_mm)} mm flown exactly ` +
          `${concave ? "on the concave arc centre locus to the span endpoints" : "with feathered entry/exit"}, ` +
          `sharp remainder uncut, after the pocket and before the profile; ` +
          `${concave ? "bull-nose floor-fillet finish suppressed for this span (never double-flown); " : ""}` +
          `scallop residual decomposed in sim extra/envelope ` +
          `(opt out with config roundover.fly=false)`,
      );
      return true;
    };
    // Partial shape verdict for one anchor's candidates:
    // "partial" (one cylinder + <=2 spheres), "multiple"
    // (several span faces at partial coverage), or null
    // (full-ring / mixed / bspline path names it).
    const partialShape = (
      cands: RingCand[], bspline: RingCand[], wallSegs: ClassSeg[] | null,
    ): "partial" | "multiple" | null => {
      if (bspline.length || !cands.length) return null;
      const radii = cands.map((c) => c.radius);
      if (Math.max(...radii) - Math.min(...radii) > radiusTol) return null;
      const cyls = cands.filter((c) =>
        !c.sphere && infoOfFace(c.face)?.majorRadius === undefined);
      const toruses = cands.filter((c) =>
        !c.sphere && infoOfFace(c.face)?.majorRadius !== undefined);
      const spheres = cands.filter((c) => c.sphere);
      if (cyls.length === 1 && !toruses.length && spheres.length <= 2) {
        return "partial";
      }
      if (cyls.length + toruses.length > 1 && wallSegs) {
        const R = radii.reduce((a, b) => a + b, 0) / radii.length;
        const expectArea = segsPerimeter(wallSegs) * ((Math.PI / 2) * R);
        const faceArea = cands.reduce((a, c) => a + c.face.area, 0);
        if (expectArea > 0 && faceArea < 0.7 * expectArea) return "multiple";
      }
      return null;
    };
    const claimRingCands = (cands: RingCand[]): void => {
      for (const c of cands) claimedInternal.add(c.face);
    };
    // Measured pocket-floor ring per pocket (flown or
    // not): the island-base loop prices clearance to
    // the opposite fillet from it and never flies a
    // base ring over a measured-but-unflown floor ring
    // (the bull-nose finish owns both — never double).
    const floorRingByPocket = new Map<PocketRec, { radius: number; flown: boolean }>();
    // -- pocket floor-fillet rings, anchored on pocket
    // floor faces (suppressed ones included: sphere
    // corners read freeform and suppress the pocket).
    for (const p of [...pockets]) {
      if (!p.poly.length || p.segs.some((sg) => sg.kind === "poly")) continue;
      let { cands, bspline } = collectRing(p.segs, p.poly, p.z, null);
      if (!cands.length && !bspline.length) continue;
      const loc = "pocket-floor";
      // Face-wire anchor: a rounded plan-corner floor
      // is coplanar fragments; census the ring on the
      // merged face boundary, not the fragment strip.
      // Full-ring coverage falls through to the census
      // ring path below unchanged.
      const wire = faceWireOf(p);
      let anchorSegs = p.segs;
      let anchorPoly = p.poly;
      let faceWireAnchored = false;
      if (wire) {
        const union = collectRing(wire.outer.segs, wire.outer.poly, p.z, null);
        if (union.cands.length || union.bspline.length) {
          cands = union.cands;
          bspline = union.bspline;
          anchorSegs = wire.outer.segs;
          anchorPoly = wire.outer.poly;
          faceWireAnchored = true;
        }
      }
      const radii0 = cands.map((c) => c.radius);
      const rGuess = radii0.length
        ? radii0.reduce((a, b) => a + b, 0) / radii0.length
        : bspline[0]!.radius;
      const wall = expandRingWall(p.segs, p.poly, rGuess, cands);
      const mixedWhy = wire ? mixedPartialWhy(loc, cands, anchorSegs) : null;
      if (mixedWhy) {
        claimRingCands(cands);
        claimRingCands(bspline);
        ambiguous(mixedWhy);
        continue;
      }
      const shape = partialShape(cands, bspline,
        faceWireAnchored ? anchorSegs : wall?.segs ?? null);
      if (shape === "multiple") {
        claimRingCands(cands);
        ambiguous(
          `pocket-floor fillet R${fmt(rGuess)} mm: multiple partial spans on one ring ` +
            `(${cands.length} fillet face(s) at partial coverage) — multiple spans are not flown; hand post work stands`,
        );
        continue;
      }
      if (shape === "partial") {
        claimRingCands(cands);
        const cyl = cands.find((c) => !c.sphere)!;
        const spheres = cands.filter((c) => c.sphere);
        const R = cyl.radius;
        const meas = measureStraightPartial(loc, "pocket_floor", anchorSegs, anchorPoly, cyl, spheres, R);
        if ("why" in meas) { ambiguous(meas.why); continue; }
        floorRingByPocket.set(p, { radius: R, flown: false });
        const wallBbox = segsBbox(meas.wallSegs);
        if (p.depth <= R + 0.2) {
          ambiguous(
            `partial pocket-floor fillet R${fmt(R)} mm over pocket depth ${fmt(p.depth)} mm: radius reaches the pocket top, ` +
              `no vertical wall band above the fillet — not a floor roundover a contour family flies; redesign or hand work`,
          );
          continue;
        }
        const spanMid = {
          x: (meas.span.endpoints_mm[0][0] + meas.span.endpoints_mm[1][0]) / 2,
          y: (meas.span.endpoints_mm[0][1] + meas.span.endpoints_mm[1][1]) / 2,
        };
        const clearance = rayClearance(spanMid,
          { x: meas.span.normal_mm![0], y: meas.span.normal_mm![1] },
          [meas.wallPoly,
            ...(faceWireAnchored && wire
              ? wire.inners.map((l) => l.poly)
              : p.innerPolys.filter((poly) => poly?.length))]);
        const notes: string[] = [];
        if (faceWireAnchored && wire) {
          notes.push(
            `face-wire anchor (${wire.fragments.length} coplanar floor fragments merged)`);
        }
        if (p.suppressed) {
          p.suppressed = false;
          const supPrefix =
            `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)}`;
          for (let i = flags.length - 1; i >= 0; i--) {
            if (flags[i]!.startsWith(supPrefix)) flags.splice(i, 1);
          }
          notes.push("suppressed pocket restored at full depth (sphere corners are the fillet span)");
        }
        let tangentStrips = 0;
        const tangentPockets = new Set<PocketRec>();
        for (const q of pockets) {
          if (q === p || q.suppressed || !q.poly.length) continue;
          if (Math.abs(q.z - (p.z + R)) > 0.06) continue;
          const qb = bboxOfPoly(q.poly);
          if (qb[0] < wallBbox[0] - 0.15 || qb[2] > wallBbox[2] + 0.15 ||
              qb[1] < wallBbox[1] - 0.15 || qb[3] > wallBbox[3] + 0.15) continue;
          q.suppressed = true;
          tangentStrips++;
          tangentPockets.add(q);
          if (p.parent === q) {
            p.parent = null;
            p.start = 0;
            p.cut = p.depth;
          }
        }
        if (tangentStrips) {
          notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
        }
        for (const cand of mergedCandidates) {
          if (cand.recovered || (cand.pocket !== p && !tangentPockets.has(cand.pocket) &&
              !(wire && wire.fragments.includes(cand.pocket)))) continue;
          const fi = flags.findIndex(
            (f) => f.startsWith("THROUGH FEATURE MERGED WITH POCKET:") &&
              f.includes(fmtPct(cand.farFrac)),
          );
          if (fi >= 0) flags.splice(fi, 1);
          cand.recovered = true;
          notes.push("merged-opening flag consumed (opening expansion is the fillet span)");
        }
        const measured =
          `partial pocket-floor fillet R${fmt(R)} mm (${cands.length} fillet face(s)), ` +
          `straight span ${fmt(meas.span.span_length_mm)} mm, ` +
          `wall ${fmt(wallBbox[2] - wallBbox[0])}x${fmt(wallBbox[3] - wallBbox[1])} mm, ` +
          `floor Z ${fmt(p.z)}, pocket depth ${fmt(p.depth)} mm, clearance run ${fmt(clearance)} mm` +
          (notes.length ? `, ${notes.join(", ")}` : "");
        const flown = disposePartialSpan({
          edge: "pocket_floor", loc, R, span: meas.span,
          segs: meas.wallSegs, poly: meas.wallPoly, cands, measured,
          clearance, heightMm: p.depth,
          startDepthMm: zmax - (p.z + R), floorZMm: p.z,
          layerBase: `ROUNDOVER_POCKET_FLOOR_R${fmt(R)}`, pocketRef: p,
        });
        if (flown) {
          floorRingByPocket.get(p)!.flown = true;
          p.segs = meas.wallSegs;
          p.poly = meas.wallPoly;
          if (faceWireAnchored && wire) {
            // One pocket outline stands for the whole
            // face; inner loops are the island outlines.
            // The stored wire's outer loop becomes the
            // wall outline later anchors price against.
            wire.outer = { segs: meas.wallSegs, poly: meas.wallPoly };
            p.inner = wire.inners.map((l) => l.segs);
            p.innerPolys = wire.inners.map((l) => l.poly);
            adoptFaceWire(wire, p);
          }
        }
        continue;
      }
      const R = ringRadius(loc, cands, bspline, wall?.segs ?? null);
      if (R === null || wall === null) continue;
      floorRingByPocket.set(p, { radius: R, flown: false });
      const wallBbox = segsBbox(wall.segs);
      if (p.depth <= R + 0.2) {
        ambiguous(
          `pocket-floor fillet R${fmt(R)} mm over pocket depth ${fmt(p.depth)} mm: radius reaches the pocket top, ` +
            `no vertical wall band above the fillet — not a floor roundover a contour family flies; redesign or hand work`,
        );
        continue;
      }
      // Clearance run from the wall to the opposite
      // fillet (collapse width less R) or an island
      // obstruction inside the pocket, whichever binds.
      let lo = 0;
      let hi = Math.min(wallBbox[2] - wallBbox[0], wallBbox[3] - wallBbox[1]) / 2 + 1;
      for (let i = 0; i < 16; i++) {
        const mid = (lo + hi) / 2;
        if (expandPocketOutline(wall.segs, wall.poly, -mid) !== null) lo = mid;
        else hi = mid;
      }
      let clearance = Math.max(0, 2 * lo - R - 0.05);
      for (let wi = 0; wi < p.inner.length; wi++) {
        if (!p.innerPolys[wi]?.length) continue;
        clearance = Math.min(clearance,
          segSetDist(wall.segs, wall.poly, p.inner[wi]!, p.innerPolys[wi]!));
      }
      // Corrections where the ring owns the artifacts,
      // whether flown or not.
      const notes: string[] = [];
      if (p.suppressed) {
        p.suppressed = false;
        const supPrefix =
          `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)}`;
        for (let i = flags.length - 1; i >= 0; i--) {
          if (flags[i]!.startsWith(supPrefix)) flags.splice(i, 1);
        }
        notes.push("suppressed pocket restored at full depth (sphere corners are the fillet ring)");
      }
      let tangentStrips = 0;
      const tangentPockets = new Set<PocketRec>();
      for (const q of pockets) {
        if (q === p || q.suppressed || !q.poly.length) continue;
        if (Math.abs(q.z - (p.z + R)) > 0.06) continue;
        // Tangent ring face, whole or split into strips:
        // outline inside the wall bbox at the tangent z.
        const qb = bboxOfPoly(q.poly);
        if (qb[0] < wallBbox[0] - 0.15 || qb[2] > wallBbox[2] + 0.15 ||
            qb[1] < wallBbox[1] - 0.15 || qb[3] > wallBbox[3] + 0.15) continue;
        q.suppressed = true;
        tangentStrips++;
        tangentPockets.add(q);
        if (p.parent === q) {
          p.parent = null;
          p.start = 0;
          p.cut = p.depth;
        }
      }
      if (tangentStrips) {
        notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
      }
      for (const cand of mergedCandidates) {
        if (cand.recovered || (cand.pocket !== p && !tangentPockets.has(cand.pocket))) continue;
        const fi = flags.findIndex(
          (f) => f.startsWith("THROUGH FEATURE MERGED WITH POCKET:") &&
            f.includes(fmtPct(cand.farFrac)),
        );
        if (fi >= 0) flags.splice(fi, 1);
        cand.recovered = true;
        notes.push("merged-opening flag consumed (opening expansion is the fillet ring)");
      }
      const measured =
        `pocket-floor fillet R${fmt(R)} mm (${cands.length} fillet face(s)), ` +
        `wall ${fmt(wallBbox[2] - wallBbox[0])}x${fmt(wallBbox[3] - wallBbox[1])} mm, ` +
        `floor Z ${fmt(p.z)}, pocket depth ${fmt(p.depth)} mm, clearance run ${fmt(clearance)} mm` +
        (notes.length ? `, ${notes.join(", ")}` : "");
      const ball = selectBall();
      if (ball === null) {
        notFlown(measured,
          `no ball-nose named in config and none in the tool crib — name one in config ` +
            `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
            `a V-bit cannot fly a radius)`);
        continue;
      }
      const rb = ball.dia / 2;
      if (rb > R + 1e-9) {
        notFlown(measured,
          `ball dia ${fmt(ball.dia)} mm does not fit the concave fillet R${fmt(R)} mm — ` +
            `use a smaller ball (dia <= ${fmt(2 * R)} mm) or finish the fillet by hand`);
        continue;
      }
      if (clearance < R + rb - 1e-9) {
        notFlown(measured,
          `narrow pocket: the ball groove reaches the opposite wall/island obstruction ` +
            `(clearance run ${fmt(clearance)} mm < R${fmt(R)} + ball radius ${fmt(rb)} mm) — ` +
            `use a smaller ball (dia <= ${fmt(2 * Math.max(0, clearance - R))} mm) or finish the fillet by hand`);
        continue;
      }
      const priced = pocketFloorPassCount(R, ball.dia, scallopMm);
      if (priced === null || priced.passes > 361) {
        notFlown(measured,
          `scallop target ${fmt(scallopMm)} mm prices ${priced?.passes ?? "an unusable number of"} passes ` +
            `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`);
        continue;
      }
      const layerName = uniqueLayerName(`ROUNDOVER_POCKET_FLOOR_R${fmt(R)}`, wallBbox);
      roundoverDetections.push({
        edge: "pocket_floor",
        segs: wall.segs,
        poly: wall.poly,
        radiusMm: R,
        route: "ball-nose",
        ballDiaMm: ball.dia,
        bitRadiusMm: 0,
        bitDiaMm: 0,
        radiusTolMm: radiusTol,
        depthMm: R,
        startDepthMm: zmax - (p.z + R),
        floorZMm: p.z,
        scallopMm,
        passes: priced.passes,
        stepoverMm: priced.stepoverMm,
        toolSource: ball.source,
        layerName,
        internalDepthMm: p.depth,
        clearanceMm: clearance,
        pocketRef: p,
      });
      floorRingByPocket.get(p)!.flown = true;
      for (const c of cands) roundoverFaces.add(c.face);
      // Pocket outline to the wall; claiming the faces
      // above keeps the bull-nose record unrecorded —
      // the ball route flies the fillet, never both.
      p.segs = wall.segs;
      p.poly = wall.poly;
      flags.push(
        `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
          `${fmt(ball.dia)} mm from ${ball.source}, ${priced.passes} contour passes at scallop target ` +
          `${fmt(scallopMm)} mm (arc stepover ${fmt(priced.stepoverMm)} mm), ` +
          `inset from the pocket wall on the concave arc centre locus after the pocket and before the profile; ` +
          `bull-nose floor-fillet finish suppressed for this pocket (never double-flown); ` +
          `scallop residual decomposed in sim extra/envelope ` +
          `(opt out with config roundover.fly=false)`,
      );
    }

    // -- island/boss-base rings (v428islandbasefillet),
    // anchored on the pocket floor face's inner wires:
    // the inner wire is the fillet tangent outline, the
    // island wall is that outline shrunk by R, and the
    // concave fillet faces sit INSIDE the tangent
    // outline (centre R/sqrt2 from it, lower half of
    // the band) — the mirror of the pocket-floor ring.
    // Runs after the floor loop (clearance prices the
    // opposite fillet; a measured-but-unflown floor
    // ring keeps the bull-nose finish owning both) and
    // before island-top (the tangent-ring pocket at
    // floor+R is consumed here, not read as a top
    // anchor's tangent strip).
    for (const p of [...pockets]) {
      if (p.suppressed || !p.poly.length) continue;
      for (let wi = 0; wi < p.inner.length; wi++) {
        const tangentSegs = p.inner[wi]!;
        const tangentPoly = p.innerPolys[wi]!;
        if (!tangentPoly?.length || tangentSegs.some((sg) => sg.kind === "poly")) continue;
        const cands: RingCand[] = [];
        const bspline: RingCand[] = [];
        for (const info of nonprismInfo) {
          const f = info.face;
          if (outerCandFaces.has(f) || claimedInternal.has(f)) continue;
          if (Math.abs(f.bbox.zmin - p.z) > 0.06) continue;
          const cx = f.center.x, cy = f.center.y;
          if (!pointInPolygon(cx, cy, tangentPoly)) continue;
          const d = distToClassSegs({ x: cx, y: cy }, tangentSegs);
          const cand = ringCandOf(info);
          // Concave disposition, as collectRing: centre
          // in the lower half of the band.
          if (cand && f.center.z > f.bbox.zmin + cand.radius / 2) continue;
          if (cand) {
            if (Math.abs(d - cand.radius / Math.SQRT2) <=
                Math.max(0.35, 0.3 * cand.radius)) {
              cands.push(cand);
            }
          } else if (info.kind === "freeform" && d <= 3.0) {
            const prof = measureBsplineProfile(f, zmin, zmax);
            if (prof.kind === "roundover") {
              bspline.push({ face: f, radius: prof.radius });
            }
          }
        }
        if (!cands.length && !bspline.length) continue;
        const loc = "island-base";
        const radii0 = cands.map((c) => c.radius);
        const rGuess = radii0.length
          ? radii0.reduce((a, b) => a + b, 0) / radii0.length
          : bspline[0]!.radius;
        const wall = expandPocketOutline(tangentSegs, tangentPoly, -rGuess);
        // A partial ring's tangent outline often cannot
        // shrink by R (corner arcs collapse): price its
        // coverage against the tangent perimeter so it
        // names partial, not a spline contour. A full
        // ring whose wall cannot form keeps the
        // outline-ambiguous naming below.
        const tangentCoverage = cands.length
          ? cands.reduce((acc, c) => acc + c.face.area, 0) /
            Math.max(1e-9, segsPerimeter(tangentSegs) * ((Math.PI / 2) * rGuess))
          : 1;
        const shape = partialShape(cands, bspline, tangentSegs);
        if (shape === "multiple") {
          claimRingCands(cands);
          ambiguous(
            `island-base fillet R${fmt(rGuess)} mm: multiple partial spans on one ring ` +
              `(${cands.length} fillet face(s) at partial coverage) — multiple spans are not flown; hand post work stands`,
          );
          continue;
        }
        if (shape === "partial") {
          claimRingCands(cands);
          const cyl = cands.find((c) => !c.sphere)!;
          const spheres = cands.filter((c) => c.sphere);
          const R = cyl.radius;
          const meas = measureStraightPartial(loc, "island_base", tangentSegs, tangentPoly, cyl, spheres, R);
          if ("why" in meas) { ambiguous(meas.why); continue; }
          const wallBbox = segsBbox(meas.wallSegs);
          const wallCx = (wallBbox[0] + wallBbox[2]) / 2;
          const wallCy = (wallBbox[1] + wallBbox[3]) / 2;
          let topZ: number | null = null;
          for (const lvl of zLevels) {
            if (!(lvl.z > p.z + 0.06)) continue;
            if (topZ !== null && lvl.z <= topZ) continue;
            for (const f of lvl.faces) {
              const fb = f.bbox;
              if (fb.xmin < wallBbox[0] - 0.15 || fb.xmax > wallBbox[2] + 0.15 ||
                  fb.ymin < wallBbox[1] - 0.15 || fb.ymax > wallBbox[3] + 0.15) continue;
              const poly = wireSamplePoints(kernel, f.outer);
              if (poly.length >= 3 && pointInPolygon(wallCx, wallCy, poly)) {
                topZ = lvl.z;
                break;
              }
            }
          }
          if (topZ === null) {
            ambiguous(
              `partial island-base fillet R${fmt(R)} mm at floor Z ${fmt(p.z)}: no island top face ` +
                `decomposed inside the island wall (island height unmeasured — the fillet ` +
                `may consume the whole wall band)`,
            );
            continue;
          }
          const height = topZ - p.z;
          if (height <= R + 0.2) {
            ambiguous(
              `partial island-base fillet R${fmt(R)} mm over island height ${fmt(height)} mm: radius reaches the island top, ` +
                `no vertical wall band above the fillet — not an island-base roundover a contour family flies; redesign or hand work`,
            );
            continue;
          }
          // Face-wire clearance: price the run against
          // the merged floor boundary, not a fragment
          // seam (rounded plan corners).
          const wire = faceWireOf(p);
          const floorRing = floorRingByPocket.get(p) ??
            wire?.fragments
              .map((f) => floorRingByPocket.get(f))
              .find((r) => r !== undefined);
          const spanMid = {
            x: (meas.span.endpoints_mm[0][0] + meas.span.endpoints_mm[1][0]) / 2,
            y: (meas.span.endpoints_mm[0][1] + meas.span.endpoints_mm[1][1]) / 2,
          };
          const tangentBbox0 = bboxOfPoly(tangentPoly);
          const clearance = rayClearance(spanMid,
            { x: meas.span.normal_mm![0], y: meas.span.normal_mm![1] },
            wire
              ? [wire.outer.poly,
                  ...wire.inners
                    .filter((l) => !bboxNear(bboxOfPoly(l.poly), tangentBbox0))
                    .map((l) => l.poly)]
              : [p.poly, ...p.innerPolys.filter((poly, wj) => wj !== wi && poly?.length)]) -
            (floorRing?.flown ? floorRing.radius : 0);
          const notes: string[] = [];
          if (wire) {
            notes.push(
              `face-wire anchor (${wire.fragments.length} coplanar floor fragments merged)`);
          }
          const tangentBbox = bboxOfPoly(tangentPoly);
          let tangentStrips = 0;
          for (const q of pockets) {
            if (q === p || q.suppressed || !q.poly.length) continue;
            if (Math.abs(q.z - (p.z + R)) > 0.06) continue;
            const qb = bboxOfPoly(q.poly);
            if (qb[0] < tangentBbox[0] - 0.15 || qb[2] > tangentBbox[2] + 0.15 ||
                qb[1] < tangentBbox[1] - 0.15 || qb[3] > tangentBbox[3] + 0.15) continue;
            if (qb[0] >= wallBbox[0] - 0.15 && qb[2] <= wallBbox[2] + 0.15 &&
                qb[1] >= wallBbox[1] - 0.15 && qb[3] <= wallBbox[3] + 0.15) continue;
            q.suppressed = true;
            tangentStrips++;
          }
          if (tangentStrips) {
            notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
          }
          const measured =
            `partial island-base fillet R${fmt(R)} mm (${cands.length} fillet face(s)), ` +
            `straight span ${fmt(meas.span.span_length_mm)} mm, ` +
            `island wall ${fmt(wallBbox[2] - wallBbox[0])}x${fmt(wallBbox[3] - wallBbox[1])} mm, ` +
            `floor Z ${fmt(p.z)}, island height ${fmt(height)} mm, ` +
            `clearance run ${fmt(clearance)} mm` +
            (notes.length ? `, ${notes.join(", ")}` : "");
          if (floorRing && !floorRing.flown) {
            notFlown(measured,
              `the pocket-floor fillet R${fmt(floorRing.radius)} mm on the same pocket is measured but not flown, ` +
                `so the bull-nose floor finish owns both rings — flying the island-base ball route alone would ` +
                `suppress it and strand the floor fillet (never double-flown); fly both rings or finish by hand`);
            continue;
          }
          const flown = disposePartialSpan({
            edge: "island_base", loc, R, span: meas.span,
            segs: meas.wallSegs, poly: meas.wallPoly, cands, measured,
            clearance, heightMm: height,
            startDepthMm: zmax - (p.z + R), floorZMm: p.z,
            layerBase: `ROUNDOVER_ISLAND_BASE_R${fmt(R)}`, pocketRef: p,
          });
          if (flown) {
            p.inner[wi] = meas.wallSegs;
            p.innerPolys[wi] = meas.wallPoly;
            if (wire) {
              const pb = segsBbox(p.segs);
              const ob = segsBbox(wire.outer.segs);
              const fragmentOutline =
                (pb[2] - pb[0]) * (pb[3] - pb[1]) <
                (ob[2] - ob[0]) * (ob[3] - ob[1]) - 1;
              if (fragmentOutline) {
                // One pocket outline stands for the
                // whole floor face, island wall loop
                // replacing the tangent inner loop.
                p.segs = wire.outer.segs;
                p.poly = wire.outer.poly;
                p.inner = wire.inners.map((l) =>
                  bboxNear(bboxOfPoly(l.poly), tangentBbox0)
                    ? meas.wallSegs : l.segs);
                p.innerPolys = wire.inners.map((l) =>
                  bboxNear(bboxOfPoly(l.poly), tangentBbox0)
                    ? meas.wallPoly : l.poly);
              }
              adoptFaceWire(wire, p);
            }
          }
          continue;
        }
        const R = ringRadius(loc, cands, bspline,
          wall?.segs ?? (tangentCoverage < 0.7 || tangentCoverage > 1.4
            ? tangentSegs : null));
        if (R === null) continue;
        if (wall === null) {
          ambiguous(
            `island-base fillet R${fmt(R)} mm: tangent outline shrunk by the radius does not form an island wall outline ` +
              `(spline/poly contour the roundover offset cannot fly)`,
          );
          continue;
        }
        const wallBbox = segsBbox(wall.segs);
        const wallCx = (wallBbox[0] + wallBbox[2]) / 2;
        const wallCy = (wallBbox[1] + wallBbox[3]) / 2;
        // Island height from the island top face: the
        // highest planar face above the floor whose
        // outline contains the island centre and sits
        // inside the wall bbox (sharp top = wall outline,
        // top fillet = inset outline, flush boss = part
        // top). The tangent-ring face at floor+R sits
        // OUTSIDE the wall bbox and never qualifies.
        let topZ: number | null = null;
        for (const lvl of zLevels) {
          if (!(lvl.z > p.z + 0.06)) continue;
          if (topZ !== null && lvl.z <= topZ) continue;
          for (const f of lvl.faces) {
            const fb = f.bbox;
            if (fb.xmin < wallBbox[0] - 0.15 || fb.xmax > wallBbox[2] + 0.15 ||
                fb.ymin < wallBbox[1] - 0.15 || fb.ymax > wallBbox[3] + 0.15) continue;
            const poly = wireSamplePoints(kernel, f.outer);
            if (poly.length >= 3 && pointInPolygon(wallCx, wallCy, poly)) {
              topZ = lvl.z;
              break;
            }
          }
        }
        if (topZ === null) {
          ambiguous(
            `island-base fillet R${fmt(R)} mm at floor Z ${fmt(p.z)}: no island top face ` +
              `decomposed inside the island wall (island height unmeasured — the fillet ` +
              `may consume the whole wall band)`,
          );
          continue;
        }
        const height = topZ - p.z;
        if (height <= R + 0.2) {
          ambiguous(
            `island-base fillet R${fmt(R)} mm over island height ${fmt(height)} mm: radius reaches the island top, ` +
              `no vertical wall band above the fillet — not an island-base roundover a contour family flies; redesign or hand work`,
          );
          continue;
        }
        // Clearance run from the island wall to the
        // obstruction the ball groove must clear: the
        // pocket wall (less the opposite floor fillet's
        // tangent run when that ring is measured — the
        // floor outline already carries it when the
        // floor ring did not fly) or a neighbour
        // island's tangent outline, whichever binds.
        const floorRing = floorRingByPocket.get(p);
        let clearance = segSetDist(wall.segs, wall.poly, p.segs, p.poly) -
          (floorRing?.flown ? floorRing.radius : 0);
        for (let wj = 0; wj < p.inner.length; wj++) {
          if (wj === wi || !p.innerPolys[wj]?.length) continue;
          clearance = Math.min(clearance,
            segSetDist(wall.segs, wall.poly, p.inner[wj]!, p.innerPolys[wj]!));
        }
        // Corrections where the ring owns the artifacts,
        // whether flown or not: the tangent-ring pocket
        // at floor+R (outline inside the tangent bbox)
        // and the circular island-wall hole census.
        const notes: string[] = [];
        const tangentBbox = bboxOfPoly(tangentPoly);
        let tangentStrips = 0;
        for (const q of pockets) {
          if (q === p || q.suppressed || !q.poly.length) continue;
          if (Math.abs(q.z - (p.z + R)) > 0.06) continue;
          const qb = bboxOfPoly(q.poly);
          if (qb[0] < tangentBbox[0] - 0.15 || qb[2] > tangentBbox[2] + 0.15 ||
              qb[1] < tangentBbox[1] - 0.15 || qb[3] > tangentBbox[3] + 0.15) continue;
          // A real pocket whose floor is the tangent z
          // but whose outline is the island top (inside
          // the wall) is island-top clearing, not the
          // tangent ring: only strips reaching outside
          // the wall bbox are the fillet band.
          if (qb[0] >= wallBbox[0] - 0.15 && qb[2] <= wallBbox[2] + 0.15 &&
              qb[1] >= wallBbox[1] - 0.15 && qb[3] <= wallBbox[3] + 0.15) continue;
          q.suppressed = true;
          tangentStrips++;
        }
        if (tangentStrips) {
          notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
        }
        if (wall.segs.length === 1 && wall.segs[0]!.kind === "circle") {
          const wc = wall.segs[0]!;
          const hi = holes.findIndex((h) =>
            Math.abs(h.cx - wc.c.x) < 0.1 && Math.abs(h.cy - wc.c.y) < 0.1 &&
            Math.abs(h.dia - 2 * wc.r) <= 0.15 &&
            Math.abs(h.z0 - (p.z + R)) <= 0.1);
          if (hi >= 0) {
            holes.splice(hi, 1);
            notes.push("island-wall hole census consumed (island outline restored on the pocket)");
          }
        }
        const measured =
          `island-base fillet R${fmt(R)} mm (${cands.length} fillet face(s)), ` +
          `island wall ${fmt(wallBbox[2] - wallBbox[0])}x${fmt(wallBbox[3] - wallBbox[1])} mm, ` +
          `floor Z ${fmt(p.z)}, island height ${fmt(height)} mm, ` +
          `clearance run ${fmt(clearance)} mm` +
          (notes.length ? `, ${notes.join(", ")}` : "");
        if (floorRing && !floorRing.flown) {
          notFlown(measured,
            `the pocket-floor fillet R${fmt(floorRing.radius)} mm on the same pocket is measured but not flown, ` +
              `so the bull-nose floor finish owns both rings — flying the island-base ball route alone would ` +
              `suppress it and strand the floor fillet (never double-flown); fly both rings or finish by hand`);
          continue;
        }
        const ball = selectBall();
        if (ball === null) {
          notFlown(measured,
            `no ball-nose named in config and none in the tool crib — name one in config ` +
              `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
              `a V-bit cannot fly a radius)`);
          continue;
        }
        const rb = ball.dia / 2;
        if (rb > R + 1e-9) {
          notFlown(measured,
            `ball dia ${fmt(ball.dia)} mm does not fit the concave island-base fillet R${fmt(R)} mm — ` +
              `use a smaller ball (dia <= ${fmt(2 * R)} mm) or finish the fillet by hand`);
          continue;
        }
        if (clearance < R + rb - 1e-9) {
          notFlown(measured,
            `narrow island-to-pocket-wall gap: the ball groove reaches the pocket wall/opposite fillet ` +
              `(clearance run ${fmt(clearance)} mm < R${fmt(R)} + ball radius ${fmt(rb)} mm) — ` +
              `use a smaller ball (dia <= ${fmt(2 * Math.max(0, clearance - R))} mm) or finish the fillet by hand`);
          continue;
        }
        const priced = pocketFloorPassCount(R, ball.dia, scallopMm);
        if (priced === null || priced.passes > 361) {
          notFlown(measured,
            `scallop target ${fmt(scallopMm)} mm prices ${priced?.passes ?? "an unusable number of"} passes ` +
              `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`);
          continue;
        }
        const layerName = uniqueLayerName(`ROUNDOVER_ISLAND_BASE_R${fmt(R)}`, wallBbox);
        roundoverDetections.push({
          edge: "island_base",
          segs: wall.segs,
          poly: wall.poly,
          radiusMm: R,
          route: "ball-nose",
          ballDiaMm: ball.dia,
          bitRadiusMm: 0,
          bitDiaMm: 0,
          radiusTolMm: radiusTol,
          depthMm: R,
          startDepthMm: zmax - (p.z + R),
          floorZMm: p.z,
          scallopMm,
          passes: priced.passes,
          stepoverMm: priced.stepoverMm,
          toolSource: ball.source,
          layerName,
          internalDepthMm: height,
          clearanceMm: clearance,
          pocketRef: p,
        });
        for (const c of cands) roundoverFaces.add(c.face);
        // Island outline to the wall; claiming the faces
        // above keeps the bull-nose record unrecorded
        // for this ring — the ball route flies the
        // fillet, never both. Not-flown leaves the
        // tangent outline for bull-nose attribution.
        p.inner[wi] = wall.segs;
        p.innerPolys[wi] = wall.poly;
        flags.push(
          `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
            `${fmt(ball.dia)} mm from ${ball.source}, ${priced.passes} contour passes at scallop target ` +
            `${fmt(scallopMm)} mm (arc stepover ${fmt(priced.stepoverMm)} mm), ` +
            `offset outward from the island wall on the concave arc centre locus after the pocket and before the profile; ` +
            `bull-nose floor-fillet finish suppressed for this ring (never double-flown); ` +
            `scallop residual decomposed in sim extra/envelope ` +
            `(opt out with config roundover.fly=false)`,
        );
      }
    }

    // -- island/boss-top rings, anchored on island top
    // faces (spurious shallow pockets) and flush boss
    // top inner wires on the part top face.
    interface IslandAnchor {
      segs: ClassSeg[]; poly: Pt[]; topZ: number; pocket: PocketRec | null;
    }
    const islandAnchors: IslandAnchor[] = [];
    for (const q of pockets) {
      if (!q.poly.length || q.segs.some((sg) => sg.kind === "poly")) continue;
      islandAnchors.push({ segs: q.segs, poly: q.poly, topZ: q.z, pocket: q });
    }
    for (const w of topInner) {
      const segs = wireSegments(kernel, w);
      const poly = wireSamplePoints(kernel, w);
      if (!segs.length || poly.length < 3 || segs.some((sg) => sg.kind === "poly")) continue;
      islandAnchors.push({ segs, poly, topZ: zmax, pocket: null });
    }
    // Flush boss top: its top face is a separate face
    // at zmax whose outer wire is the top contour.
    for (const f of topFaces) {
      const segs = wireSegments(kernel, f.outer);
      const poly = wireSamplePoints(kernel, f.outer);
      if (!segs.length || poly.length < 3 || segs.some((sg) => sg.kind === "poly")) continue;
      islandAnchors.push({ segs, poly, topZ: zmax, pocket: null });
    }
    for (const anchor of islandAnchors) {
      let { cands, bspline } = collectRing(anchor.segs, anchor.poly, null, anchor.topZ);
      if (!cands.length && !bspline.length) continue;
      // A pocket-top ring's faces sit inside its opening
      // wire; collectRing only takes centres outside the
      // outline, so an opening anchor collects nothing.
      const loc = "island/boss-top";
      // Face-wire anchor: a rounded plan-corner island
      // top is coplanar fragments; census the ring on
      // the merged top boundary, not a fragment strip.
      const wire = anchor.pocket ? faceWireOf(anchor.pocket) : null;
      let anchorSegs = anchor.segs;
      let anchorPoly = anchor.poly;
      let faceWireAnchored = false;
      if (wire) {
        const union = collectRing(wire.outer.segs, wire.outer.poly, null, anchor.topZ);
        if (union.cands.length || union.bspline.length) {
          cands = union.cands;
          bspline = union.bspline;
          anchorSegs = wire.outer.segs;
          anchorPoly = wire.outer.poly;
          faceWireAnchored = true;
        }
      }
      const radii0 = cands.map((c) => c.radius);
      const rGuess = radii0.length
        ? radii0.reduce((a, b) => a + b, 0) / radii0.length
        : bspline[0]!.radius;
      const wall = expandRingWall(anchor.segs, anchor.poly, rGuess, cands);
      const mixedWhy = faceWireAnchored
        ? mixedPartialWhy(loc, cands, anchorSegs) : null;
      if (mixedWhy) {
        claimRingCands(cands);
        claimRingCands(bspline);
        ambiguous(mixedWhy);
        continue;
      }
      const shape = partialShape(cands, bspline,
        faceWireAnchored ? anchorSegs : wall?.segs ?? null);
      if (shape === "multiple") {
        claimRingCands(cands);
        ambiguous(
          `island/boss-top fillet R${fmt(rGuess)} mm: multiple partial spans on one ring ` +
            `(${cands.length} fillet face(s) at partial coverage) — multiple spans are not flown; hand post work stands`,
        );
        continue;
      }
      if (shape === "partial") {
        claimRingCands(cands);
        const cyl = cands.find((c) => !c.sphere)!;
        const spheres = cands.filter((c) => c.sphere);
        const R = cyl.radius;
        const meas = measureStraightPartial(loc, "island_top", anchorSegs, anchorPoly, cyl, spheres, R);
        if ("why" in meas) { ambiguous(meas.why); continue; }
        const wallBbox = segsBbox(meas.wallSegs);
        const wallCx = (wallBbox[0] + wallBbox[2]) / 2;
        const wallCy = (wallBbox[1] + wallBbox[3]) / 2;
        let containing: PocketRec | null = null;
        let clearance = Infinity;
        const spanMid = {
          x: (meas.span.endpoints_mm[0][0] + meas.span.endpoints_mm[1][0]) / 2,
          y: (meas.span.endpoints_mm[0][1] + meas.span.endpoints_mm[1][1]) / 2,
        };
        for (const p of pockets) {
          if (p === anchor.pocket || !p.poly.length) continue;
          if (!(p.z < anchor.topZ - R + 0.06)) continue;
          // Containing floor boundary is its face wire
          // when the floor is fragmented (rounded plan
          // corners): clearance prices to the true
          // pocket wall, not a fragment seam.
          const floorPoly = faceWireOf(p)?.outer.poly ?? p.poly;
          if (!pointInPolygon(wallCx, wallCy, floorPoly)) continue;
          const pb = bboxOfPoly(floorPoly);
          if (wallBbox[0] < pb[0] - R - 0.15 || wallBbox[2] > pb[2] + R + 0.15 ||
              wallBbox[1] < pb[1] - R - 0.15 || wallBbox[3] > pb[3] + R + 0.15) continue;
          const gap = rayClearance(spanMid,
            { x: meas.span.normal_mm![0], y: meas.span.normal_mm![1] },
            [floorPoly]) - R;
          if (gap < clearance) {
            clearance = gap;
            containing = p;
          }
        }
        if (containing === null) {
          ambiguous(
            `partial island/boss-top fillet R${fmt(R)} mm at top Z ${fmt(anchor.topZ)}: no containing pocket floor ` +
              `decomposed below the island wall (boss on a face the pocket census does not own)`,
          );
          continue;
        }
        const height = anchor.topZ - containing.z;
        const notes: string[] = [];
        if (faceWireAnchored && wire) {
          notes.push(
            `face-wire anchor (${wire.fragments.length} coplanar top fragments merged)`);
        }
        if (anchor.pocket && !anchor.pocket.suppressed) {
          notes.push("island-top clearing pocket stands (stock above the island top face)");
        }
        let tangentStrips = 0;
        for (const q of pockets) {
          if (q === containing || q === anchor.pocket || q.suppressed || !q.poly.length) continue;
          if (wire && wire.fragments.includes(q)) continue;
          if (Math.abs(q.z - (anchor.topZ - R)) > 0.06) continue;
          const qb = bboxOfPoly(q.poly);
          if (qb[0] < wallBbox[0] - 0.15 || qb[2] > wallBbox[2] + 0.15 ||
              qb[1] < wallBbox[1] - 0.15 || qb[3] > wallBbox[3] + 0.15) continue;
          q.suppressed = true;
          tangentStrips++;
        }
        if (tangentStrips) {
          notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
        }
        let vcarveArtifacts = 0;
        for (let i = flags.length - 1; i >= 0; i--) {
          if (flags[i]!.startsWith(
            `vcarve_ambiguous: tapered-wall pocket floor Z ${fmt(anchor.topZ - R)}`,
          )) {
            flags.splice(i, 1);
            vcarveArtifacts++;
          }
        }
        if (vcarveArtifacts) {
          notes.push(`${vcarveArtifacts} tapered-wall v-carve artifact(s) at the fillet band consumed (sphere corners)`);
        }
        const measured =
          `partial island/boss-top fillet R${fmt(R)} mm (${cands.length} fillet face(s)), ` +
          `straight span ${fmt(meas.span.span_length_mm)} mm, ` +
          `island wall ${fmt(wallBbox[2] - wallBbox[0])}x${fmt(wallBbox[3] - wallBbox[1])} mm, ` +
          `top Z ${fmt(anchor.topZ)}, island height ${fmt(height)} mm, ` +
          `pocket-wall clearance ${fmt(clearance)} mm` +
          (notes.length ? `, ${notes.join(", ")}` : "");
        const flown = disposePartialSpan({
          edge: "island_top", loc, R, span: meas.span,
          segs: anchorSegs, poly: anchorPoly, cands, measured,
          clearance, heightMm: height,
          startDepthMm: zmax - anchor.topZ, floorZMm: anchor.topZ - R,
          layerBase: `ROUNDOVER_ISLAND_TOP_R${fmt(R)}`,
        });
        if (flown && faceWireAnchored && wire && anchor.pocket) {
          // One clearing outline stands for the whole
          // top face (the face-wire loop itself).
          anchor.pocket.segs = anchorSegs;
          anchor.pocket.poly = anchorPoly;
          anchor.pocket.inner = wire.inners.map((l) => l.segs);
          anchor.pocket.innerPolys = wire.inners.map((l) => l.poly);
          adoptFaceWire(wire, anchor.pocket);
        }
        continue;
      }
      const R = ringRadius(loc, cands, bspline, wall?.segs ?? null);
      if (R === null || wall === null) continue;
      const wallBbox = segsBbox(wall.segs);
      const wallCx = (wallBbox[0] + wallBbox[2]) / 2;
      const wallCy = (wallBbox[1] + wallBbox[3]) / 2;
      // Containing pocket: floor below the island top,
      // outline containing the island wall. The island
      // wire on its floor (when present) must match the
      // wall outline — that is the ownership proof.
      let containing: PocketRec | null = null;
      let clearance = Infinity;
      for (const p of pockets) {
        if (p === anchor.pocket || !p.poly.length) continue;
        if (!(p.z < anchor.topZ - R + 0.06)) continue;
        if (!pointInPolygon(wallCx, wallCy, p.poly)) continue;
        const pb = bboxOfPoly(p.poly);
        if (wallBbox[0] < pb[0] - R - 0.15 || wallBbox[2] > pb[2] + R + 0.15 ||
            wallBbox[1] < pb[1] - R - 0.15 || wallBbox[3] > pb[3] + R + 0.15) continue;
        const gap = segSetDist(wall.segs, wall.poly, p.segs, p.poly);
        if (gap < clearance) {
          clearance = gap;
          containing = p;
        }
      }
      if (containing === null) {
        ambiguous(
          `island/boss-top fillet R${fmt(R)} mm at top Z ${fmt(anchor.topZ)}: no containing pocket floor ` +
            `decomposed below the island wall (boss on a face the pocket census does not own)`,
        );
        continue;
      }
      const height = anchor.topZ - containing.z;
      // Corrections where the ring owns the artifacts,
      // whether flown or not.
      const notes: string[] = [];
      if (anchor.pocket && !anchor.pocket.suppressed) {
        // The shallow pocket over the island top is real
        // clearing: stock above the island top face must
        // come off before the groove flies. It stands.
        notes.push("island-top clearing pocket stands (stock above the island top face)");
      }
      let tangentStrips = 0;
      for (const q of pockets) {
        if (q === containing || q === anchor.pocket || q.suppressed || !q.poly.length) continue;
        if (Math.abs(q.z - (anchor.topZ - R)) > 0.06) continue;
        const qb = bboxOfPoly(q.poly);
        if (qb[0] < wallBbox[0] - 0.15 || qb[2] > wallBbox[2] + 0.15 ||
            qb[1] < wallBbox[1] - 0.15 || qb[3] > wallBbox[3] + 0.15) continue;
        q.suppressed = true;
        tangentStrips++;
      }
      if (tangentStrips) {
        notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
      }
      if (wall.segs.length === 1 && wall.segs[0]!.kind === "circle") {
        const wc = wall.segs[0]!;
        const hi = holes.findIndex((h) =>
          Math.abs(h.cx - wc.c.x) < 0.1 && Math.abs(h.cy - wc.c.y) < 0.1 &&
          Math.abs(h.dia - 2 * wc.r) <= 0.15 &&
          Math.abs(h.z0 - containing!.z) <= 0.1);
        if (hi >= 0) {
          holes.splice(hi, 1);
          notes.push("island-wall hole census consumed (island outline restored on the pocket)");
        }
      }
      let vcarveArtifacts = 0;
      for (let i = flags.length - 1; i >= 0; i--) {
        if (flags[i]!.startsWith(
          `vcarve_ambiguous: tapered-wall pocket floor Z ${fmt(anchor.topZ - R)}`,
        )) {
          flags.splice(i, 1);
          vcarveArtifacts++;
        }
      }
      if (vcarveArtifacts) {
        notes.push(`${vcarveArtifacts} tapered-wall v-carve artifact(s) at the fillet band consumed (sphere corners)`);
      }
      const measured =
        `island/boss-top fillet R${fmt(R)} mm (${cands.length} fillet face(s)), ` +
        `island wall ${fmt(wallBbox[2] - wallBbox[0])}x${fmt(wallBbox[3] - wallBbox[1])} mm, ` +
        `top Z ${fmt(anchor.topZ)}, island height ${fmt(height)} mm, ` +
        `pocket-wall clearance ${fmt(clearance)} mm` +
        (notes.length ? `, ${notes.join(", ")}` : "");
      const ball = selectBall();
      if (ball === null) {
        notFlown(measured,
          `no ball-nose named in config and none in the tool crib — name one in config ` +
            `roundover.ball_dia_mm or record a ball-nose in the tool crib (tool data is never invented; ` +
            `a V-bit cannot fly a radius)`);
        continue;
      }
      const rb = ball.dia / 2;
      if (height < R + rb - 1e-9) {
        notFlown(measured,
          `the ball groove reaches the pocket floor: island height ${fmt(height)} mm < ` +
            `R${fmt(R)} + ball radius ${fmt(rb)} mm — use a smaller ball ` +
            `(dia <= ${fmt(2 * Math.max(0, height - R))} mm) or round over by hand`);
        continue;
      }
      if (clearance <= ball.dia + 1e-9) {
        notFlown(measured,
          `narrow island-to-pocket-wall gap: the ball groove reaches the pocket wall ` +
            `(clearance ${fmt(clearance)} mm <= ball dia ${fmt(ball.dia)} mm) — ` +
            `use a smaller ball (dia < ${fmt(clearance)} mm) or round over by hand`);
        continue;
      }
      const priced = roundoverPassCount(R, ball.dia, scallopMm);
      if (priced === null || priced.passes > 361) {
        notFlown(measured,
          `scallop target ${fmt(scallopMm)} mm prices ${priced?.passes ?? "an unusable number of"} passes ` +
            `for R${fmt(R)} mm with a ${fmt(ball.dia)} mm ball — name a coarser roundover.scallop_mm`);
        continue;
      }
      const layerName = uniqueLayerName(`ROUNDOVER_ISLAND_TOP_R${fmt(R)}`, wallBbox);
      roundoverDetections.push({
        edge: "island_top",
        segs: anchor.segs,
        poly: anchor.poly,
        radiusMm: R,
        route: "ball-nose",
        ballDiaMm: ball.dia,
        bitRadiusMm: 0,
        bitDiaMm: 0,
        radiusTolMm: radiusTol,
        depthMm: R + rb,
        startDepthMm: zmax - anchor.topZ,
        floorZMm: anchor.topZ - R,
        scallopMm,
        passes: priced.passes,
        stepoverMm: priced.stepoverMm,
        toolSource: ball.source,
        layerName,
        internalDepthMm: height,
        clearanceMm: clearance,
      });
      for (const c of cands) roundoverFaces.add(c.face);
      flags.push(
        `roundover_detected: ${measured} — ${layerName} layer proposed with ball-nose dia ` +
          `${fmt(ball.dia)} mm from ${ball.source}, ${priced.passes} contour passes at scallop target ` +
          `${fmt(scallopMm)} mm (arc stepover ${fmt(priced.stepoverMm)} mm), ` +
          `offset outward from the island top contour after the pocket and before the profile; ` +
          `scallop residual decomposed in sim extra/envelope ` +
          `(opt out with config roundover.fly=false)`,
      );
    }
    // -- partial arc spans (v428partialfloorisland):
    // a torus covering part of a circular pocket-floor
    // / island-top / island-base ring. The straight
    // anchors above collect by face centre outside the
    // outline, which a partial torus centroid fails —
    // census unclaimed torus faces directly, measure
    // sweep/terminations from the face wire, and fly
    // exactly the arc. Full tori (sweep ~360) belong to
    // the ring paths above and are claimed there.
    {
      const torusInfos = nonprismInfo.filter((info) =>
        info.kind === "fillet" && info.majorRadius !== undefined &&
        typeof info.radius === "number" &&
        !outerCandFaces.has(info.face) && !claimedInternal.has(info.face) &&
        // Pocket-top/hole and bottom internal tori sit
        // in the part top/bottom band and belong to the
        // internal partial paths below, never claimed
        // here; floor/island tori sit strictly inside.
        info.face.bbox.zmax < zmax - 0.06 &&
        info.face.bbox.zmin > zmin + 0.06 &&
        Math.abs((info.face.bbox.zmax - info.face.bbox.zmin) - info.radius) <=
          Math.max(0.1, 0.1 * info.radius));
      const circleSegs = (c: Pt, r: number): ClassSeg[] =>
        [{ kind: "circle", c, r }];
      const circlePoly = (c: Pt, r: number): Pt[] =>
        Array.from({ length: 64 }, (_, i) => ({
          x: c.x + r * Math.cos((i / 64) * 2 * Math.PI),
          y: c.y + r * Math.sin((i / 64) * 2 * Math.PI),
        }));
      // Group by centre + z band: several partial tori
      // on one ring are multiple spans, named.
      const groups = new Map<string, NonPrismInfo[]>();
      for (const info of torusInfos) {
        const wire = wireSegments(kernel, info.face.outer);
        const arc = wire.find((sg) => sg.kind === "arc" || sg.kind === "circle");
        if (!arc || (arc.kind !== "arc" && arc.kind !== "circle")) continue;
        const key = `${pyRound(arc.c.x, 2)},${pyRound(arc.c.y, 2)},` +
          `${pyRound(info.face.bbox.zmin, 2)},${pyRound(info.face.bbox.zmax, 2)}`;
        const g = groups.get(key) ?? [];
        g.push(info);
        groups.set(key, g);
      }
      for (const group of groups.values()) {
        const info = group[0]!;
        const R = info.radius!;
        const major = info.majorRadius!;
        const zLo = info.face.bbox.zmin;
        const zHi = info.face.bbox.zmax;
        // Probe sweep with floor radii; edge assignment
        // below re-measures with its own contour radius.
        const probe = measureArcPartial("pocket-floor", info, R, major + R, major);
        if ("why" in probe) continue; // full torus / unmeasurable: ring paths own it
        const centre = probe.centre;
        if (group.length > 1) {
          for (const g of group) claimedInternal.add(g.face);
          ambiguous(
            `partial arc fillet R${fmt(R)} mm at (${fmt(centre.x)},${fmt(centre.y)}): multiple partial arc spans on one ring ` +
              `(${group.length} torus face(s)) — multiple spans are not flown; hand post work stands`,
          );
          continue;
        }
        const cands: RingCand[] = [{ face: info.face, radius: R }];
        // Island-base: pocket floor inner wire carries
        // the tangent arc (radius = major) at this centre.
        let basePocket: PocketRec | null = null;
        let baseWire = -1;
        for (const p of pockets) {
          if (p.suppressed || !p.poly.length) continue;
          if (Math.abs(p.z - zLo) > 0.06) continue;
          for (let wi = 0; wi < p.inner.length; wi++) {
            const hit = p.inner[wi]!.some((sg) =>
              (sg.kind === "arc" || sg.kind === "circle") &&
              Math.abs(sg.r - major) <= 0.1 &&
              Math.hypot(sg.c.x - centre.x, sg.c.y - centre.y) <= 0.15);
            if (hit) { basePocket = p; baseWire = wi; break; }
          }
          if (basePocket) break;
        }
        if (basePocket) {
          const p = basePocket;
          const loc = "island-base";
          claimedInternal.add(info.face);
          const meas = measureArcPartial(loc, info, R, major - R, major);
          if ("why" in meas) { ambiguous(meas.why); continue; }
          const wallSegs = circleSegs(centre, major - R);
          const wallPoly = circlePoly(centre, major - R);
          const wallBbox = segsBbox(wallSegs);
          let topZ: number | null = null;
          for (const lvl of zLevels) {
            if (!(lvl.z > p.z + 0.06)) continue;
            if (topZ !== null && lvl.z <= topZ) continue;
            for (const f of lvl.faces) {
              const fb = f.bbox;
              if (fb.xmin < wallBbox[0] - 0.15 || fb.xmax > wallBbox[2] + 0.15 ||
                  fb.ymin < wallBbox[1] - 0.15 || fb.ymax > wallBbox[3] + 0.15) continue;
              const poly = wireSamplePoints(kernel, f.outer);
              if (poly.length >= 3 && pointInPolygon(centre.x, centre.y, poly)) {
                topZ = lvl.z;
                break;
              }
            }
          }
          if (topZ === null) {
            ambiguous(
              `partial island-base arc fillet R${fmt(R)} mm at floor Z ${fmt(p.z)}: no island top face decomposed inside the island wall — not flown`,
            );
            continue;
          }
          const height = topZ - p.z;
          if (height <= R + 0.2) {
            ambiguous(
              `partial island-base arc fillet R${fmt(R)} mm over island height ${fmt(height)} mm: radius reaches the island top — not flown; redesign or hand work`,
            );
            continue;
          }
          const floorRing = floorRingByPocket.get(p);
          const clearance = segSetDist(wallSegs, wallPoly, p.segs, p.poly) -
            (floorRing?.flown ? floorRing.radius : 0);
          const notes: string[] = [];
          const tangentBbox: [number, number, number, number] = [
            centre.x - major, centre.y - major, centre.x + major, centre.y + major];
          let tangentStrips = 0;
          for (const q of pockets) {
            if (q === p || q.suppressed || !q.poly.length) continue;
            if (Math.abs(q.z - (p.z + R)) > 0.06) continue;
            const qb = bboxOfPoly(q.poly);
            if (qb[0] < tangentBbox[0] - 0.15 || qb[2] > tangentBbox[2] + 0.15 ||
                qb[1] < tangentBbox[1] - 0.15 || qb[3] > tangentBbox[3] + 0.15) continue;
            if (qb[0] >= wallBbox[0] - 0.15 && qb[2] <= wallBbox[2] + 0.15 &&
                qb[1] >= wallBbox[1] - 0.15 && qb[3] <= wallBbox[3] + 0.15) continue;
            q.suppressed = true;
            tangentStrips++;
          }
          if (tangentStrips) {
            notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
          }
          const hi = holes.findIndex((h) =>
            Math.abs(h.cx - centre.x) < 0.1 && Math.abs(h.cy - centre.y) < 0.1 &&
            Math.abs(h.dia - 2 * (major - R)) <= 0.15 &&
            h.z0 >= p.z - 0.1 && h.z0 <= p.z + R + 0.1);
          if (hi >= 0) {
            holes.splice(hi, 1);
            notes.push("island-wall hole census consumed (island outline restored on the pocket)");
          }
          const measured =
            `partial island-base fillet R${fmt(R)} mm (1 fillet face(s)), ` +
            `arc span ${fmt(meas.span.span_length_mm)} mm sweep ${fmt(meas.span.sweep_deg!)} deg, ` +
            `island wall dia ${fmt(2 * (major - R))} mm, floor Z ${fmt(p.z)}, ` +
            `island height ${fmt(height)} mm, clearance run ${fmt(clearance)} mm` +
            (notes.length ? `, ${notes.join(", ")}` : "");
          if (floorRing && !floorRing.flown) {
            notFlown(measured,
              `the pocket-floor fillet R${fmt(floorRing.radius)} mm on the same pocket is measured but not flown, ` +
                `so the bull-nose floor finish owns both rings — flying the island-base ball route alone would ` +
                `suppress it and strand the floor fillet (never double-flown); fly both rings or finish by hand`);
            continue;
          }
          const flown = disposePartialSpan({
            edge: "island_base", loc, R, span: meas.span,
            segs: wallSegs, poly: wallPoly, cands, measured,
            clearance, heightMm: height,
            startDepthMm: zmax - (p.z + R), floorZMm: p.z,
            layerBase: `ROUNDOVER_ISLAND_BASE_R${fmt(R)}`, pocketRef: p,
          });
          if (flown) {
            p.inner[baseWire] = wallSegs;
            p.innerPolys[baseWire] = wallPoly;
          }
          continue;
        }
        // Pocket-floor: pocket floor at the torus bottom,
        // centre inside its outline.
        let floorPocket: PocketRec | null = null;
        for (const p of pockets) {
          if (!p.poly.length) continue;
          if (Math.abs(p.z - zLo) > 0.06) continue;
          if (!pointInPolygon(centre.x, centre.y, p.poly)) continue;
          floorPocket = p;
          break;
        }
        if (floorPocket) {
          const p = floorPocket;
          const loc = "pocket-floor";
          claimedInternal.add(info.face);
          const meas = measureArcPartial(loc, info, R, major + R, major);
          if ("why" in meas) { ambiguous(meas.why); continue; }
          floorRingByPocket.set(p, { radius: R, flown: false });
          const wallSegs = circleSegs(centre, major + R);
          const wallPoly = circlePoly(centre, major + R);
          const wallBbox = segsBbox(wallSegs);
          if (p.depth <= R + 0.2) {
            ambiguous(
              `partial pocket-floor arc fillet R${fmt(R)} mm over pocket depth ${fmt(p.depth)} mm: radius reaches the pocket top — not flown; redesign or hand work`,
            );
            continue;
          }
          const clearance = 2 * major;
          const notes: string[] = [];
          if (p.suppressed) {
            p.suppressed = false;
            const supPrefix =
              `POCKET SUPPRESSED (non-vertical walls, no toolpath): floor Z ${fmt(p.z)}, depth ${fmt(p.depth)}`;
            for (let i = flags.length - 1; i >= 0; i--) {
              if (flags[i]!.startsWith(supPrefix)) flags.splice(i, 1);
            }
            notes.push("suppressed pocket restored at full depth (torus arc is the fillet span)");
          }
          let tangentStrips = 0;
          const tangentPockets = new Set<PocketRec>();
          for (const q of pockets) {
            if (q === p || q.suppressed || !q.poly.length) continue;
            if (Math.abs(q.z - (p.z + R)) > 0.06) continue;
            const qb = bboxOfPoly(q.poly);
            if (qb[0] < wallBbox[0] - 0.15 || qb[2] > wallBbox[2] + 0.15 ||
                qb[1] < wallBbox[1] - 0.15 || qb[3] > wallBbox[3] + 0.15) continue;
            q.suppressed = true;
            tangentStrips++;
            tangentPockets.add(q);
            if (p.parent === q) {
              p.parent = null;
              p.start = 0;
              p.cut = p.depth;
            }
          }
          if (tangentStrips) {
            notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
          }
          for (const cand of mergedCandidates) {
            if (cand.recovered || (cand.pocket !== p && !tangentPockets.has(cand.pocket))) continue;
            const fi = flags.findIndex(
              (f) => f.startsWith("THROUGH FEATURE MERGED WITH POCKET:") &&
                f.includes(fmtPct(cand.farFrac)),
            );
            if (fi >= 0) flags.splice(fi, 1);
            cand.recovered = true;
            notes.push("merged-opening flag consumed (opening expansion is the fillet span)");
          }
          const measured =
            `partial pocket-floor fillet R${fmt(R)} mm (1 fillet face(s)), ` +
            `arc span ${fmt(meas.span.span_length_mm)} mm sweep ${fmt(meas.span.sweep_deg!)} deg, ` +
            `wall dia ${fmt(2 * (major + R))} mm, floor Z ${fmt(p.z)}, ` +
            `pocket depth ${fmt(p.depth)} mm, clearance run ${fmt(clearance)} mm` +
            (notes.length ? `, ${notes.join(", ")}` : "");
          const flown = disposePartialSpan({
            edge: "pocket_floor", loc, R, span: meas.span,
            segs: wallSegs, poly: wallPoly, cands, measured,
            clearance, heightMm: p.depth,
            startDepthMm: zmax - (p.z + R), floorZMm: p.z,
            layerBase: `ROUNDOVER_POCKET_FLOOR_R${fmt(R)}`, pocketRef: p,
          });
          if (flown) {
            floorRingByPocket.get(p)!.flown = true;
            p.segs = wallSegs;
            p.poly = wallPoly;
          }
          continue;
        }
        // Island-top: clearing pocket floor at the torus
        // top, centre inside its outline; containing
        // pocket floor below.
        let anchorPocket: PocketRec | null = null;
        for (const q of pockets) {
          if (!q.poly.length) continue;
          if (Math.abs(q.z - zHi) > 0.06) continue;
          if (!pointInPolygon(centre.x, centre.y, q.poly)) continue;
          anchorPocket = q;
          break;
        }
        if (anchorPocket) {
          const loc = "island/boss-top";
          claimedInternal.add(info.face);
          const meas = measureArcPartial(loc, info, R, major, major + R);
          if ("why" in meas) { ambiguous(meas.why); continue; }
          const wallSegs = circleSegs(centre, major + R);
          const wallPoly = circlePoly(centre, major + R);
          const wallBbox = segsBbox(wallSegs);
          let containing: PocketRec | null = null;
          let clearance = Infinity;
          for (const p of pockets) {
            if (p === anchorPocket || !p.poly.length) continue;
            if (!(p.z < zHi - R + 0.06)) continue;
            if (!pointInPolygon(centre.x, centre.y, p.poly)) continue;
            const gap = segSetDist(wallSegs, wallPoly, p.segs, p.poly);
            if (gap < clearance) {
              clearance = gap;
              containing = p;
            }
          }
          if (containing === null) {
            ambiguous(
              `partial island/boss-top arc fillet R${fmt(R)} mm at top Z ${fmt(zHi)}: no containing pocket floor decomposed below the island wall — not flown`,
            );
            continue;
          }
          const height = zHi - containing.z;
          const notes: string[] = [];
          if (!anchorPocket.suppressed) {
            notes.push("island-top clearing pocket stands (stock above the island top face)");
          }
          let tangentStrips = 0;
          for (const q of pockets) {
            if (q === containing || q === anchorPocket || q.suppressed || !q.poly.length) continue;
            if (Math.abs(q.z - (zHi - R)) > 0.06) continue;
            const qb = bboxOfPoly(q.poly);
            if (qb[0] < wallBbox[0] - 0.15 || qb[2] > wallBbox[2] + 0.15 ||
                qb[1] < wallBbox[1] - 0.15 || qb[3] > wallBbox[3] + 0.15) continue;
            q.suppressed = true;
            tangentStrips++;
          }
          if (tangentStrips) {
            notes.push(`${tangentStrips} tangent-ring pocket(s) suppressed (fillet band, not a pocket)`);
          }
          const hi = holes.findIndex((h) =>
            Math.abs(h.cx - centre.x) < 0.1 && Math.abs(h.cy - centre.y) < 0.1 &&
            Math.abs(h.dia - 2 * (major + R)) <= 0.15 &&
            Math.abs(h.z0 - containing!.z) <= 0.1);
          if (hi >= 0) {
            holes.splice(hi, 1);
            notes.push("island-wall hole census consumed (island outline restored on the pocket)");
          }
          let vcarveArtifacts = 0;
          for (let i = flags.length - 1; i >= 0; i--) {
            if (flags[i]!.startsWith(
              `vcarve_ambiguous: tapered-wall pocket floor Z ${fmt(zHi - R)}`,
            )) {
              flags.splice(i, 1);
              vcarveArtifacts++;
            }
          }
          if (vcarveArtifacts) {
            notes.push(`${vcarveArtifacts} tapered-wall v-carve artifact(s) at the fillet band consumed (sphere corners)`);
          }
          const measured =
            `partial island/boss-top fillet R${fmt(R)} mm (1 fillet face(s)), ` +
            `arc span ${fmt(meas.span.span_length_mm)} mm sweep ${fmt(meas.span.sweep_deg!)} deg, ` +
            `island wall dia ${fmt(2 * (major + R))} mm, top Z ${fmt(zHi)}, ` +
            `island height ${fmt(height)} mm, pocket-wall clearance ${fmt(clearance)} mm` +
            (notes.length ? `, ${notes.join(", ")}` : "");
          disposePartialSpan({
            edge: "island_top", loc, R, span: meas.span,
            segs: circleSegs(centre, major), poly: circlePoly(centre, major),
            cands, measured,
            clearance, heightMm: height,
            startDepthMm: zmax - zHi, floorZMm: zHi - R,
            layerBase: `ROUNDOVER_ISLAND_TOP_R${fmt(R)}`,
          });
          continue;
        }
        ambiguous(
          `partial arc fillet R${fmt(R)} mm at (${fmt(centre.x)},${fmt(centre.y)}) Z ${fmt(zLo)}..${fmt(zHi)}: ` +
            `no pocket floor / island anchor measures the span ownership — not flown`,
        );
        claimedInternal.add(info.face);
      }
    }
    measureInternal("top");
    measureInternal("bottom");
  }

  // ---- post-processing plan
  const locateFeature = (
    cx: number,
    cy: number,
    cz: number,
    zLow?: number,
    // B13: a freeform face's CENTRE can sit millimetres inside the
    // silhouette (a roundover's centre is ~R/2 in from the wall, and the
    // silhouette is the flat faces' outline, inset R from the wall), so
    // the centre test misses it. The caller may instead pass the
    // boundary test: the face's outer wire touches the silhouette.
    outerByBoundary = false,
  ): { key: string; text: string; pocket: PocketRec | null } => {
    if (profilePoly.length && (outerByBoundary || distToPolyBoundary(cx, cy, profilePoly) < 2.0)) {
      if (cz > zmax - 3.0) return { key: "outer_top", text: "outer top edge", pocket: null };
      if (cz < zmin + 3.0) return { key: "outer_bottom", text: "outer bottom edge", pocket: null };
      return { key: "outer_edge", text: "outer edge", pocket: null };
    }
    let bestPocket: PocketRec | null = null;
    let bestScore: number | null = null;
    for (const p of pockets) {
      if (!p.poly.length) continue;
      if (pointInPolygon(cx, cy, p.poly) || distToPolyBoundary(cx, cy, p.poly) < 2.0) {
        const score = zLow !== undefined ? Math.abs(zLow - p.z) : 0.0;
        if (bestScore === null || score < bestScore) {
          bestScore = score;
          bestPocket = p;
        }
      }
    }
    if (bestPocket !== null) {
      const p = bestPocket;
      if (Math.abs(cz - p.z) < 2.0) {
        return { key: "pocket_floor", text: `pocket floor (Z ${fmt(p.z)})`, pocket: p };
      }
      return { key: "pocket_top", text: `pocket top edge (floor Z ${fmt(p.z)})`, pocket: p };
    }
    for (const h of holes) {
      if (Math.hypot(cx - h.cx, cy - h.cy) < h.dia / 2 + 1.0) {
        return { key: "hole", text: `hole D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)})`, pocket: null };
      }
    }
    return { key: "other", text: `face at (${pyFormatFixed(cx, 1)},${pyFormatFixed(cy, 1)}), Z ${fmt(cz)}`, pocket: null };
  };
  const postProcess: PostProcessEntry[] = [];
  const seenPp = new Map<string, PostProcessEntry>();
  // V4.15: sculpted (freeform) faces the classifier decides are
  // finishable from above — collected here (the method is known
  // per face in this loop), emitted as FINISH layers in the
  // layer-building section below. zSpan/area feed the layer's
  // est (the surface payload itself carries only geometry).
  const finishFaces: { surface: FinishSurface; zSpan: number; surfaceZMax: number; area: number; boundaryNote?: string; scallopNote?: string }[] = [];
  const overrides = opts.postMethodOverrides;
  // V4.17: floor-fillet radii per pocket (the bull-nose signal);
  // v427bullnoseislandbase: attributed per boundary segment, so
  // the outer outline expands by the OUTER fillet radius and an
  // island outline shrinks by the ISLAND-base radius, each
  // segment by its own radius when they differ. A single
  // min-radius across both boundaries left a ledge ring around a
  // filleted island and gouged a sharp outer wall when only the
  // island was filleted. min (the tightest radius) is the
  // bull-nose tool radius the layer carries as
  // est.floor_fillet_radius_mm; max > min is flagged at layer
  // build (one bull-nose cannot match differing profiles).
  // legacyOuterR: a fillet face locateFeature places at the
  // pocket floor but geometric attribution cannot pin to a
  // segment (spline wall, trimmed face) — it keeps the V4.17
  // behaviour (outer expansion by that radius) rather than
  // dropping the fillet.
  interface FloorFilletRec {
    min: number;
    max: number;
    outerSegR: (number | null)[];
    innerSegR: Map<number, (number | null)[]>;
    legacyOuterR: number | null;
  }
  const floorFilletByPocket = new Map<PocketRec, FloorFilletRec>();
  const floorFilletRecFor = (p: PocketRec): FloorFilletRec => {
    let rec = floorFilletByPocket.get(p);
    if (!rec) {
      rec = {
        min: Infinity,
        max: 0,
        outerSegR: new Array<number | null>(p.segs.length).fill(null),
        innerSegR: new Map(),
        legacyOuterR: null,
      };
      floorFilletByPocket.set(p, rec);
    }
    return rec;
  };
  const recordFloorFillet = (
    p: PocketRec,
    radius: number,
    loop: "outer" | number,
    seg: number,
  ): void => {
    const rec = floorFilletRecFor(p);
    const r = pyRound(radius, 3);
    rec.min = Math.min(rec.min, r);
    rec.max = Math.max(rec.max, r);
    const arr =
      loop === "outer"
        ? rec.outerSegR
        : (rec.innerSegR.get(loop) ??
          rec.innerSegR
            .set(loop, new Array<number | null>(p.inner[loop]?.length ?? 0).fill(null))
            .get(loop)!);
    if (seg >= 0 && seg < arr.length) {
      // Two faces on one segment (split fillet): the smaller
      // radius moves the outline (never gouge); max above still
      // records the larger for the differing-radii flag.
      arr[seg] = arr[seg] === null ? r : Math.min(arr[seg]!, r);
    }
  };
  /** The outer boundary's governing fillet radius (min across
   * attributed outer segments + any legacy face), or undefined
   * when the outer wall is sharp / unfilleted. Shared-step
   * region expansion reads this — an island-only fillet must not
   * expand a sibling's outer outline. */
  const outerFloorFilletRc = (p: PocketRec): number | undefined => {
    const rec = floorFilletByPocket.get(p);
    if (!rec) return undefined;
    const vals = rec.outerSegR.filter((v): v is number => v !== null);
    if (rec.legacyOuterR !== null) vals.push(rec.legacyOuterR);
    return vals.length ? Math.min(...vals) : undefined;
  };
  /** A pocket's island outlines at their walls (shrunk by the
   * island-base fillet radii, floor wire when sharp or when the
   * shrink cannot run) — the outlines its layer carries, for
   * shared-step region measurement. */
  const islandWallPolys = (p: PocketRec): Pt[][] => {
    const rec = floorFilletByPocket.get(p);
    if (!rec) return p.innerPolys;
    return p.innerPolys.map((poly, wi) => {
      const ds = (p.inner[wi] ?? []).map((_, i) => -(rec.innerSegR.get(wi)?.[i] ?? 0));
      if (!ds.some((d) => d < 0)) return poly;
      return expandPocketOutline(p.inner[wi]!, poly, ds)?.poly ?? poly;
    });
  };
  /** Attribute a fillet face to the pocket-floor boundary
   * segment it rounds, or null. A floor fillet's face bbox sits
   * exactly on the floor (zmin = floor z, z-span = radius), and
   * its UV-centre surface point (the 45° point of the quarter
   * fillet) sits radius/√2 from the floor outline segment it
   * rounds — outside the outer loop, inside an island loop.
   * locateFeature alone misses radii above ~2.9 mm (the centre
   * sits more than its 2.0 mm boundary test outside the floor
   * outline) and cannot tell island-base from outer-wall
   * fillets at all. */
  const attributeFloorFillet = (
    info: NonPrismInfo,
  ): { pocket: PocketRec; loop: "outer" | number; seg: number } | null => {
    const r = info.radius;
    if (typeof r !== "number" || !(r > 0) || !Number.isFinite(r)) return null;
    const f = info.face;
    // A circular groove (B12 half-torus channel) is not a floor
    // fillet: its centre sits at the bbox Z extreme with a ±Z
    // normal, where a quarter fillet's centre sits strictly
    // inside the Z span. Never attribute a groove.
    if (
      typeof info.majorRadius === "number" &&
      Math.abs(f.bbox.zmax - f.bbox.zmin - r) <= 0.05 &&
      (Math.abs(f.center.z - f.bbox.zmin) <= 0.05 ||
        Math.abs(f.center.z - f.bbox.zmax) <= 0.05) &&
      Math.abs(f.normal.z) > 0.9
    ) {
      return null;
    }
    const want = r / Math.SQRT2;
    const tol = Math.max(0.15, 0.08 * r);
    let best: { pocket: PocketRec; loop: "outer" | number; seg: number; err: number } | null =
      null;
    for (const p of pockets) {
      if (!p.poly.length) continue;
      if (Math.abs(f.bbox.zmin - p.z) > 0.1) continue;
      if (Math.abs(f.bbox.zmax - f.bbox.zmin - r) > Math.max(0.1, 0.05 * r)) continue;
      const loops: { loop: "outer" | number; segs: ClassSeg[] }[] = [
        { loop: "outer", segs: p.segs },
        ...p.inner.map((segs, wi) => ({ loop: wi as number, segs })),
      ];
      for (const { loop, segs } of loops) {
        for (let si = 0; si < segs.length; si++) {
          const err = Math.abs(distToClassSegs(f.center.x, f.center.y, [segs[si]!]) - want);
          if (err <= tol && (best === null || err < best.err)) {
            best = { pocket: p, loop, seg: si, err };
          }
        }
      }
    }
    return best === null ? null : { pocket: best.pocket, loop: best.loop, seg: best.seg };
  };
  for (const info0 of nonprismInfo) {
    // v428vcarvedetect: a detected v-carve wall is cut by
    // the VCARVE layer — no post-process / finish entry.
    if (vcarveWallFaces.has(info0.face)) continue;
    // v428chamferdetect: a flown chamfer face is cut by
    // the CHAMFER layer — no post-process entry.
    if (chamferFaces.has(info0.face)) continue;
    // v428countersinkfly: a flown countersink cone is
    // cut by the COUNTERSINK layer — no drill-press
    // post-process entry.
    if (countersinkFaces.has(info0.face)) continue;
    // v428roundoverfly: a flown roundover face is cut
    // by the ROUNDOVER layer — no post-process entry.
    if (roundoverFaces.has(info0.face)) continue;
    // v428engraving: a flown groove face is cut by the
    // ENGRAVING layer — no post-process entry.
    if (engravingFaces.has(info0.face)) continue;
    let info = info0;
    const f = info.face;
    let kind: NonPrismInfo["kind"] = info.kind;
    let locKey: string;
    let locText: string;
    let pocket: PocketRec | null = null;
    if (kind === "taper") {
      // For a cone, the FACE centre is unreliable — it is the
      // centre of mass of the conical surface, which sits off
      // the axis. Use the cone's axis location instead.
      const c: [number, number, number] = [
        info.cx ?? f.center.x,
        info.cy ?? f.center.y,
        ((info.z0 ?? 0) + (info.z1 ?? 0)) / 2,
      ];
      ({ key: locKey, text: locText, pocket } = locateFeature(c[0], c[1], c[2], info.z0));
      // A chamfer on a CIRCULAR edge is a cone, not a plane: a
      // short cone (Z span <= 3 mm) that is not a countersink
      // is a chamfer, not a tapered wall.
      if (locKey !== "hole" && (info.z1 ?? 0) - (info.z0 ?? 0) <= 3.0) {
        kind = "chamfer";
        info = {
          ...info,
          angleDeg: pyRound(90.0 - (info.semiAngleDeg ?? 0), 1),
          zSpan: pyRound((info.z1 ?? 0) - (info.z0 ?? 0), 3),
        };
      }
    } else {
      const c = f.center;
      // B13: for a freeform face the centre test above can miss the outer
      // edge (SlingShot roundover centres sit 3.5–4.1 mm from the
      // silhouette) — test the face's boundary instead: its flat-face
      // tangent edge lies ON the silhouette. Fillet/chamfer/taper keep
      // the centre test (their centres hug the edge).
      let touchesOuter = false;
      if (kind === "freeform" && profilePoly.length) {
        for (const p of wireSamplePoints(kernel, f.outer)) {
          if (distToPolyBoundary(p.x, p.y, profilePoly) < 2.0) {
            touchesOuter = true;
            break;
          }
        }
      }
      ({ key: locKey, text: locText, pocket } = locateFeature(c.x, c.y, c.z, f.bbox.zmin, touchesOuter));
    }
    // V4.17: a fillet at a pocket floor is the bull-nose signal —
    // its radius is recorded on the pocket (below), so the
    // planner can emit a bull-nose finish for it. Only the floor
    // counts: a top-edge fillet is a roundover, not a floor
    // fillet. Geometric attribution (v427bullnoseislandbase)
    // pins the face to its boundary segment and also locates it
    // for the post-processing entry (an R3+ outer fillet's centre
    // sits past locateFeature's boundary test and filed as
    // decision_needed); unattributed faces keep the V4.17
    // locateFeature record as a legacy outer radius.
    // v427bullnosepostredundant: whether this face was recorded
    // as a pocket floor fillet (the bull-nose signal) — the
    // post-processing entry below is annotated as covered by
    // the bull-nose finish only then. A fillet the record does
    // not carry (unattributed, suppressed pocket, radius past
    // the pocket's cut span the planner reads as implausible)
    // keeps its ball-nose post step un-annotated.
    let floorFilletRecorded = false;
    if (kind === "fillet" && typeof info.radius === "number") {
      const attributed = attributeFloorFillet(info);
      if (attributed !== null) {
        recordFloorFillet(attributed.pocket, info.radius, attributed.loop, attributed.seg);
        locKey = "pocket_floor";
        locText = `pocket floor (Z ${fmt(attributed.pocket.z)})`;
        pocket = attributed.pocket;
        floorFilletRecorded = true;
      } else if (locKey === "pocket_floor" && pocket !== null) {
        const rec = floorFilletRecFor(pocket);
        const r = pyRound(info.radius, 3);
        rec.min = Math.min(rec.min, r);
        rec.max = Math.max(rec.max, r);
        rec.legacyOuterR = rec.legacyOuterR === null ? r : Math.min(rec.legacyOuterR, r);
        floorFilletRecorded = true;
      }
    }
    let feature: string;
    if (kind === "taper" && locKey === "hole") feature = "countersink";
    else if (kind === "taper") feature = "tapered wall";
    else if (kind === "freeform" && (locKey === "pocket_top" || locKey === "pocket_floor")) feature = "tapered wall";
    else if (kind === "freeform") feature = "sculpted surface";
    else feature = kind;
    let params: string;
    let tool: string;
    // B12 (V4.25): a torus "fillet" that is a full half-torus channel
    // is a circular groove, not an edge roundover. A roundover bit
    // cannot cut a channel — the groove needs a ball-nose following
    // the circular path. Detection, from the face record alone: the
    // face centre (the UV-box-centre surface point) sits at the Z
    // extreme of the face's bbox — the channel floor for an upward
    // groove, the channel crest for a downward one — the Z-span is
    // one minor radius (half the tube), and the oriented normal at
    // the centre points along ±Z (the channel opens up/down). A
    // convex bead fails it (centre at the Z MAX with an upward
    // normal — the crest, not a floor), and a quarter-torus edge
    // roundover fails it (centre strictly inside the Z span). The
    // face is named from the opening direction: +Z → top face,
    // −Z → bottom face. (The ring's R5 groove: centre at the Z MIN,
    // Z-span 5.00 = minor, normal +Z → top face. Its filing said
    // "bottom face" — that read the groove FLOOR's Z as the face's Z;
    // the floor is deep because the groove is 5 mm deep. See the
    // battery log §0.)
    let grooveFace: "top face" | "bottom face" | null = null;
    if (kind === "fillet") {
      const r = info.radius ?? 0;
      const zSpan = f.bbox.zmax - f.bbox.zmin;
      const atFloor = Math.abs(f.center.z - f.bbox.zmin) <= 0.05;
      const atCrest = Math.abs(f.center.z - f.bbox.zmax) <= 0.05;
      if (typeof info.majorRadius === "number" && Math.abs(zSpan - r) <= 0.05) {
        if (atFloor && f.normal.z > 0.9) grooveFace = "top face";
        else if (atCrest && f.normal.z < -0.9) grooveFace = "bottom face";
      }
      if (grooveFace !== null) {
        const R = info.majorRadius!;
        feature = "circular groove";
        locText = grooveFace;
        params = `R${fmt(r)} mm, ${fmt(2 * r)} mm wide, ${fmt(r)} mm deep, centreline R${fmt(R)} mm`;
        tool = `ball-nose endmill R${fmt(r)} mm — radius-matched (${fmt(2 * r)} mm ball nose), one circular pass at R${fmt(R)} mm`;
      } else {
        params = `R${fmt(info.radius ?? 0)} mm`;
        tool = `roundover bit R${fmt(info.radius ?? 0)} mm`;
      }
    } else if (kind === "chamfer") {
      params = `${pyFormatFixed(info.angleDeg ?? 0, 0)} deg, ${fmt(info.zSpan ?? 0)} mm tall`;
      tool = `chamfer bit ${pyFormatFixed(info.angleDeg ?? 0, 0)} deg`;
    } else if (kind === "taper" && locKey === "hole") {
      params = `semi-angle ${pyFormatFixed(info.semiAngleDeg ?? 0, 1)} deg`;
      tool = `countersink bit ${pyFormatFixed(info.semiAngleDeg ?? 0, 1)} deg`;
    } else if (kind === "taper") {
      params = `semi-angle ${pyFormatFixed(info.semiAngleDeg ?? 0, 1)} deg`;
      tool = "ball-nose endmill, 3D finish pass";
    } else if (kind === "freeform") {
      params = info.surfaceType ?? "freeform";
      tool = "ball-nose endmill, 3D rough + finish from STL";
    } else {
      params = "";
      tool = "";
    }
    if (feature === "tapered wall" && kind === "freeform") {
      params = "non-vertical wall";
      tool = "ball-nose endmill, 3D finish pass";
    }
    let method: string;
    let step: string;
    let alt: string | null;
    if (feature === "tapered wall") {
      [method, step, alt] = POST_TABLE[`taper/${locKey}`] ?? POST_TABLE["taper/pocket_top"]!;
    } else if (kind === "freeform") {
      // B13: a sculpted surface on the OUTER edge is a roundover in
      // practice: router table is the default (fast, and the CNC
      // alternative would need a two-sided setup when the face
      // is on the bottom of the stock — Brandon 2026-11-08). But the
      // call is only a roundover when the profile MEASURES as one:
      // an unmeasured face keeps the STL text and says so, and a
      // straight profile is a wall the profile pass cuts, not a
      // roundover. Only "sculpted surface" faces measure — a freeform
      // tapered wall keeps its own call above.
      const prof: BsplineProfile =
        feature === "sculpted surface" ? measureBsplineProfile(f, zmin, zmax) : { kind: "unknown" };
      const outer = locKey === "outer_top" || locKey === "outer_bottom" || locKey === "outer_edge";
      if (prof.kind === "roundover" && outer) {
        feature = "roundover";
        params = `R${fmt(prof.radius)} mm${prof.cornerWrap ? " (corner wrap)" : ""}`;
        tool = `roundover bit R${fmt(prof.radius)} mm`;
        if (locKey === "outer_bottom") {
          alt =
            "CNC 3D instead: 3D rough + finish from an STL in VCarve — but this face is on the bottom of the stock, so that needs a two-sided setup (flip + registration).";
        } else {
          alt = "CNC 3D instead: 3D rough + finish from an STL in VCarve.";
        }
        method = "router_table";
        const edgeWord =
          locKey === "outer_top" ? "top outer edge" : locKey === "outer_bottom" ? "bottom outer edge" : "outer edge";
        const flipWord = locKey === "outer_bottom" ? " (flip the part over)" : "";
        step =
          `Round over the ${edgeWord} on the router table${flipWord} after the CNC cut — ` +
          `measured R${fmt(prof.radius)} mm; use an R${fmt(prof.radius)} mm roundover bit.`;
      } else if (prof.kind === "wall") {
        // Straight profile on the stock outline: a vertical wall the
        // CNC profile pass already cuts — no 3D rough/finish, no bit.
        // (Gated on touching the stock bbox in X/Y so an interior
        // straight BSpline wall keeps its existing call.)
        const onStockOutline =
          Math.abs(f.bbox.xmin - bb.xmin) < 0.05 ||
          Math.abs(f.bbox.xmax - bb.xmax) < 0.05 ||
          Math.abs(f.bbox.ymin - bb.ymin) < 0.05 ||
          Math.abs(f.bbox.ymax - bb.ymax) < 0.05;
        if (onStockOutline) {
          feature = "vertical wall";
          params = `straight, Z ${fmt(f.bbox.zmin)}–${fmt(f.bbox.zmax)}`;
          tool = "CNC profile pass (PROFILE_THRU)";
          method = "cnc_3d";
          step =
            "Vertical wall — cut by the CNC profile pass (PROFILE_THRU follows the spline outline); no 3D rough/finish needed.";
          alt = null;
        } else {
          [method, step, alt] = POST_TABLE["freeform/other"]!;
        }
      } else if (prof.kind === "roundover") {
        // Measured roundover, not on the outer edge: name the radius,
        // keep the STL recommendation (no router-table option there).
        params = `R${fmt(prof.radius)} mm roundover${prof.cornerWrap ? " (corner wrap)" : ""}`;
        [method, step, alt] = POST_TABLE["freeform/other"]!;
      } else if (outer) {
        // Outer edge but no measurable radius: do NOT call it a
        // roundover — keep the STL text and say the radius is unmeasured.
        params = `${info.surfaceType ?? "freeform"} (roundover radius not measurable from the profile)`;
        [method, step, alt] = POST_TABLE["freeform/other"]!;
      } else {
        [method, step, alt] = POST_TABLE["freeform/other"]!;
      }
    } else {
      const found =
        POST_TABLE[`${kind}/${locKey}`] ??
        POST_TABLE[`${kind}/other`] ??
        (["decision_needed", "No automatic call — decide CNC vs post-process by hand for this feature.", null] as [string, string, string | null]);
      [method, step, alt] = found;
    }
    if (grooveFace !== null) {
      // B12: the step names the groove, the face, and the ball-nose —
      // and why the roundover bit is wrong. The method stays whatever
      // the table gave (decision_needed: no automated cut exists yet,
      // F5/F6), so orientation penalties and plan totals are untouched.
      const r = info.radius ?? 0;
      const R = info.majorRadius ?? 0;
      step =
        `Circular groove in the ${grooveFace} — R${fmt(r)} mm cross-section, ${fmt(2 * r)} mm wide, ` +
        `${fmt(r)} mm deep, centreline R${fmt(R)} mm. Cut with a radius-matched R${fmt(r)} mm ` +
        `(${fmt(2 * r)} mm) ball-nose endmill in one circular pass at R${fmt(R)} mm (or a smaller ` +
        `ball-nose 3D finish). A roundover bit cannot cut a groove — it only rounds an edge.`;
    }
    const overrideKey = `${kind}/${locKey}`;
    if (overrideKey in overrides) {
      // Keep the default call visible as the alternative.
      alt = `Default was ${method}: ${step}` + (alt ? ` Alternative: ${alt}` : "");
      method = overrides[overrideKey]!;
      step = `Do this step by ${method} (overridden from config).`;
    }
    // v427bullnosepostredundant: a recorded pocket floor fillet
    // is cut on the CNC by the planner's bull-nose finish (the
    // layer carries floor_fillet_radius_mm for exactly that),
    // so the entry must not tell the operator to cut it again
    // with a ball-nose post pass — annotate it as covered, the
    // V4.15 generated-finish precedent. The entry is NOT
    // suppressed: coverage is a plan decision (an overcut
    // pocket, an island-gap clip, or no bull-nose diameter
    // carrying the radius leaves the fillet NOT cut, named in
    // the plan note) and the chosen plan can change on replan,
    // so the ball-nose route stays in the step as the fallback
    // for exactly that case. A config override for
    // fillet/pocket_floor is the operator's explicit call and
    // stands un-annotated; a suppressed pocket flies no
    // bull-nose, and a radius past the pocket's cut span reads
    // as implausible to the planner (no finish) — both keep
    // the plain ball-nose step. Differing radii: the finish is
    // the tightest radius and the FLOOR FILLET RADII DIFFER
    // flag names the profile difference; no ball-nose post
    // work remains either way.
    if (
      kind === "fillet" &&
      feature === "fillet" &&
      grooveFace === null &&
      floorFilletRecorded &&
      pocket !== null &&
      // A flown pocket-floor/island-base ball route on
      // this pocket suppresses the bull-nose finish in
      // the plan, so a remaining recorded ring (e.g. a
      // partial island-base beside a flown floor ring)
      // is hand post work, never bull-nose-covered.
      !roundoverDetections.some((d) =>
        (d.edge === "pocket_floor" || d.edge === "island_base") &&
        d.pocketRef === pocket) &&
      !pocket.suppressed &&
      typeof info.radius === "number" &&
      info.radius <= pocket.cut + 1e-9 &&
      !("fillet/pocket_floor" in overrides)
    ) {
      const r = info.radius;
      tool = `bull-nose endmill, R${fmt(r)} mm corner radius (CAMwise-generated finish)`;
      step =
        `Pocket-floor fillet R${fmt(r)} mm is covered by the bull-nose finish pass in the ` +
        `tool plan (the floor fillet is recorded on the pocket layer) — no separate ` +
        `ball-nose post-processing step. Only if the chosen plan notes this fillet NOT ` +
        `cut (overcut pocket, island-gap clip, or no bull-nose diameter carries it) cut ` +
        `it with a ball-nose 3D finish pass instead, or leave the corner sharp.`;
      alt = null;
    }
    // V4.15: a sculpted surface (freeform, not a tapered wall, not
    // an outer-edge roundover) whose post-processing call is CNC
    // 3D gets a generated ball-nose finish layer — but only when
    // the surface is usable as NURBS (bspline, or a bezier that
    // carries NURBS data), big enough to finish (area >= 25 mm2
    // — a sliver is not a finish job), and a top-facing
    // heightfield (the oriented normal points up everywhere, so
    // the surface is single-valued in z and a ball-nose can
    // follow it from above). Anything else keeps the text-only
    // post-processing entry. The footprint-vs-ball-nose fit is
    // the toolplan's call (it knows the configured diameter),
    // not the classifier's.
    if (kind === "freeform" && feature === "sculpted surface" && method === "cnc_3d") {
      const sd = kernel.surfaceData(f.handle);
      const nurbs = sd.kind === "bspline" ? sd.bspline : sd.kind === "bezier" ? sd.bspline : undefined;
      if (nurbs !== undefined && f.area >= 25) {
        const ub = kernel.uvBounds(f.handle);
        const uv: [number, number, number, number] = [ub.uMin, ub.uMax, ub.vMin, ub.vMax];
        if (surfaceTopHeightfieldMinZ(nurbs, uv, f.normal) !== null) {
          const finishSurface: FinishSurface = {
            kind: sd.kind === "bezier" ? "bezier" : "bspline",
            nurbs,
            uv,
            bbox: [f.bbox.xmin, f.bbox.ymin, f.bbox.xmax, f.bbox.ymax],
            normal: f.normal,
            centerUv: f.centerUv,
          };
          // Boundary-controlled finish (v428boundaryraster,
          // opt-in): derive the classified trim boundary and
          // carry it on the surface; failure falls back to
          // the whole-patch raster by name (flag at layer
          // emission), never a guessed clip. Absent/false:
          // no derivation, no record, byte-identical.
          let boundaryNote: string | undefined;
          if (opts.finishBoundaryRaster) {
            const derived = deriveFinishBoundary(kernel, f, finishSurface);
            if (derived.boundary !== null) {
              finishSurface.boundary = derived.boundary;
              boundaryNote =
                `boundary from classified trim (outer ${derived.boundary.outer.length} pts, ` +
                `${derived.boundary.inners.length} inner(s)), excluded ` +
                `${derived.excludedUvPct.toFixed(1)}% of UV patch; raster segments clip to the ` +
                `boundary with endpoints on it, motion/coverage before-vs-after in the plan and ` +
                `toolpath notes (opt-in finish_boundary_raster)`;
            } else {
              boundaryNote =
                `boundary unavailable (${derived.reason}) — whole-patch raster stands, ` +
                `no coverage clipped (opt-in finish_boundary_raster)`;
            }
          }
          // Constant-scallop finish (v428scallop, opt-in):
          // carry the named target on the surface record —
          // estimator and generator derive row spacing from
          // it against local curvature (derivation failure
          // falls back fixed-stepover by name in the plan /
          // toolpath notes). Absent/false: no record,
          // byte-identical.
          let scallopNote: string | undefined;
          if (opts.finishConstantScallopMm !== null && opts.finishConstantScallopMm !== undefined) {
            finishSurface.constantScallopMm = opts.finishConstantScallopMm;
            scallopNote =
              `scallop target ${opts.finishConstantScallopMm} mm carried on the surface; ` +
              `raster row spacing adapts to local across curvature, rows/feed/max-scallop ` +
              `before-vs-after in the plan and toolpath notes (opt-in finish_constant_scallop_mm)`;
          }
          finishFaces.push({
            surface: finishSurface,
            zSpan: f.bbox.zmax - f.bbox.zmin,
            surfaceZMax: f.bbox.zmax,
            area: f.area,
            ...(boundaryNote !== undefined ? { boundaryNote } : {}),
            ...(scallopNote !== undefined ? { scallopNote } : {}),
          });
          // The entry now describes a generated finish, not an
          // STL job: the finish pass is CAMwise's; only 3D
          // roughing (where the surface needs it) stays manual.
          tool = "ball-nose endmill, 3D finish pass (CAMwise-generated)";
          step =
            `${step} The finish pass is generated by CAMwise (see the FINISH_SCULPTED layers); ` +
            `any 3D roughing the surface needs is still done from an STL in VCarve.`;
        }
      }
    }
    // Dedup by location TEXT, not just key: two faces can share
    // the key "pocket_top" while belonging to different pockets.
    const dedupKey = `${feature}\u0000${locText}\u0000${params}`;
    const seen = seenPp.get(dedupKey);
    if (seen) {
      seen.count = (seen.count ?? 1) + 1;
      continue;
    }
    const entry: PostProcessEntry = {
      feature,
      location: locText,
      params,
      method,
      tool,
      step,
      cnc_alternative: alt,
    };
    seenPp.set(dedupKey, entry);
    postProcess.push(entry);
  }
  for (const e of postProcess) {
    const cnt = e.count ?? 1;
    const suffix = cnt > 1 ? ` (x${cnt} faces)` : "";
    flags.push(`POST-PROCESS [${e.method}]: ${e.feature} ${e.params} at ${e.location}${suffix} — ${e.step}`);
  }

  // ---- build layers / manifest
  const layers: PartManifestLayer[] = [];
  const dxfLayers = new Map<string, ClassSeg[]>();
  const layerIndex = new Map<string, number>();

  const addLayer = (
    name: string,
    operation: LayerOperation,
    start: number,
    cut: number,
    segs: ClassSeg[],
    extra?: {
      centre?: [number, number];
      diameter?: number;
      floor_z?: number;
      depth_total?: number;
      depends_on?: string;
      est?: LayerEstimate;
    },
  ): void => {
    if (!segs.length) return;
    const existingSegs = [...(dxfLayers.get(name) ?? [])];
    const cur = dxfLayers.get(name) ?? [];
    cur.push(...segs);
    dxfLayers.set(name, cur);
    if (layerIndex.has(name)) {
      // Same layer, more geometry — merge, don't create a second
      // toolpath entry.
      const d = layers[layerIndex.get(name)!]!;
      d.segment_count += segs.length;
      if (extra && "centre" in extra && extra.centre !== undefined) {
        d.centres = [...(d.centres ?? []), extra.centre];
      }
      if (extra && extra.est) {
        const e0 = d.est;
        mergeLayerEstimate(e0, extra.est);
        if (operation === "profile" || operation === "vcarve" || operation === "chamfer" || operation === "countersink" || operation === "roundover" || operation === "engraving" || operation === "thread_milling") {
          e0.loop_count = (e0.loop_count ?? 0) + 1;
        }
        if (operation === "pocket") {
          if (!sharesEdge(segs, existingSegs)) {
            e0.loop_count = (e0.loop_count ?? 0) + 1;
          }
        }
      }
      return;
    }
    const d: PartManifestLayer = {
      layer: name,
      operation,
      start_depth: pyRound(start, 3),
      cut_depth: pyRound(cut, 3),
      segment_count: segs.length,
      est: {},
    };
    if (extra) {
      if (extra.centre !== undefined) d.centres = [extra.centre];
      if (extra.diameter !== undefined) d.diameter = extra.diameter;
      if (extra.floor_z !== undefined) d.floor_z = extra.floor_z;
      if (extra.depth_total !== undefined) d.depth_total = extra.depth_total;
      if (extra.depends_on !== undefined) d.depends_on = extra.depends_on;
      if (extra.est !== undefined) {
        d.est = { ...extra.est };
        // First-copy seam (v426producerstatsseams): the spread
        // must not carry hostile stored vcarve stats into the
        // manifest record (merge/layout are guarded by
        // descriptorproducerstats; this copy was not).
        sanitizeVCarveStatsInPlace(d.est);
      }
    }
    if ((operation === "profile" || operation === "pocket") && extra?.est !== undefined) {
      d.est.loop_count = 1;
    }
    layerIndex.set(name, layers.length);
    layers.push(d);
  };

  // Drills first. A hole that opens on an intermediate face is
  // NOT undrillable: face the stock down to that face first,
  // then drill from there (BRA-14).
  // Containment: a pocket-floor match is a Z match, not a
  // containment match — a hole can share a pocket floor's Z
  // without being inside the pocket. The hole opens on the
  // floor only when its opening disc (dia/2 + 0.05) lies
  // inside a pocket at that floor, clear of its boundary and
  // islands (an island wire that IS the hole's own opening
  // does not block it).
  const holeOnPocketFloor = (h: HoleRec): PocketRec | null => {
    const r = h.dia / 2.0 + 0.05;
    for (const cand of pocketsByFloorZ.get(pyRound(h.z1, 3)) ?? []) {
      if (!cand.poly.length) continue;
      const ownOpening = (ip: Pt[]): boolean => {
        const xs = ip.map((p) => p.x);
        const ys = ip.map((p) => p.y);
        const cx = (Math.min(...xs) + Math.max(...xs)) / 2.0;
        const cy = (Math.min(...ys) + Math.max(...ys)) / 2.0;
        return (
          Math.abs(cx - h.cx) < 0.1 &&
          Math.abs(cy - h.cy) < 0.1 &&
          ((Math.abs(Math.max(...xs) - Math.min(...xs) - h.dia) < 0.2 &&
            Math.abs(Math.max(...ys) - Math.min(...ys) - h.dia) < 0.2) ||
            // Pocket-floor countersink (v428bottom-
            // countersink): the floor inner wire is the
            // cone opening (wider than the hole), centred
            // on the same axis — the hole's own opening.
            countersinkDetections.some(
              (det) =>
                det.edge === "pocket_floor" &&
                Math.abs(det.cx - h.cx) < 0.1 &&
                Math.abs(det.cy - h.cy) < 0.1 &&
                Math.abs(det.openingZMm - h.z1) < 0.05 &&
                Math.abs(Math.max(...xs) - Math.min(...xs) - det.topDiaMm) < 0.2,
            ) ||
            // Pocket-floor thread (v428pocketfloorthread):
            // same cone opening wire, thread flown without
            // the countersink layer — still the hole's own
            // opening, drill from the pocket floor stands.
            threadDetections.some(
              (det) =>
                det.edge === "pocket_floor" &&
                Math.abs(det.cx - h.cx) < 0.1 &&
                Math.abs(det.cy - h.cy) < 0.1 &&
                Math.abs(det.openingZMm - h.z1) < 0.05 &&
                det.record.countersink_top_dia_mm !== undefined &&
                Math.abs(
                  Math.max(...xs) - Math.min(...xs) -
                    det.record.countersink_top_dia_mm,
                ) < 0.2,
            ))
        );
      };
      if (
        pointInPolygon(h.cx, h.cy, cand.poly) &&
        distToPolyBoundary(h.cx, h.cy, cand.poly) >= r &&
        (cand.innerPolys ?? []).every(
          (ip) =>
            ownOpening(ip) ||
            (!pointInPolygon(h.cx, h.cy, ip) && distToPolyBoundary(h.cx, h.cy, ip) >= r),
        )
      ) {
        return cand;
      }
    }
    return null;
  };
  // Wide-counterbore thru fixup (v428bottomcensus): the
  // counterbore fixup above only sees a wider coaxial HOLE;
  // a counterbore wider than maxDrill is a top POCKET, so the
  // thru hole under it read blind_bottom / HOLE NOT FROM TOP
  // with no drill layer — a through feature a bottom census
  // must never call second-side work. When the hole's top is
  // a (non-suppressed) pocket floor it actually opens on, it
  // is an internal drill from that floor, exactly like the
  // internal branch below. A blind_bottom hole merely
  // sharing the floor's Z outside the pocket stays
  // blind_bottom and is censused as second-side.
  for (const h of holes) {
    if (h.kind !== "blind_bottom") continue;
    if (!pocketFloorLayer.has(pyRound(h.z1, 3))) continue;
    const pk = holeOnPocketFloor(h);
    if (pk === null) continue;
    h.kind = "internal";
    flags.push(
      `COUNTERBORE THRU HOLE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) under the ${pocketLayerName(pk)} counterbore floor Z ${fmt(h.z1)} — drilled from the pocket floor, not second-side work`,
    );
  }
  const surfaceFlags = new Set<string>();
  const sortedHoles = [...holes].sort((a, b) =>
    a.kind !== b.kind ? (a.kind < b.kind ? -1 : 1) : a.dia - b.dia,
  );
  for (const h of sortedHoles) {
    // Counterbore thread census correction
    // (v428counterborethread): a flown counterbore
    // thread's tap hole drills from the counterbore
    // floor (side A internal drill at the opening
    // offset depending on the counterbore drill; side B
    // census drill with start_depth = counterbore
    // depth) — counterbore < drill < thread, the
    // counterbore itself never double-flown. Only on
    // the flown path; a named-not-flown thread leaves
    // the census standing.
    const cboreDet = threadDetections.find((det) =>
      det.record.counterbore_dia_mm !== undefined &&
      Math.abs(det.cx - h.cx) < 0.05 &&
      Math.abs(det.cy - h.cy) < 0.05 &&
      Math.abs(det.record.hole_dia_mm - h.dia) < 0.05);
    if (cboreDet && cboreDet.edge === "bottom") {
      const rec = cboreDet.record;
      bottomFeatures.push({
        type: "drill",
        side: "bottom",
        footprint_mm: [
          pyRound(h.cx - h.dia / 2, 3),
          pyRound(h.cy - h.dia / 2, 3),
          pyRound(h.cx + h.dia / 2, 3),
          pyRound(h.cy + h.dia / 2, 3),
        ],
        depth_mm: pyRound(rec.hole_depth_mm, 3),
        floor_z_mm: pyRound(cboreDet.openingZMm + rec.hole_depth_mm, 3),
        centre_mm: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
        dia_mm: pyRound(h.dia, 3),
        start_depth_mm: pyRound(rec.counterbore_depth_mm!, 3),
      });
      flags.push(
        `HOLE NOT FROM TOP (counterbore): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) opens on the bottom counterbore floor Z ${fmt(cboreDet.openingZMm)} — second-side drill, depth ${fmt(rec.hole_depth_mm)} from that floor after the counterbore drill, no toolpath emitted in this setup; cut as second-side work after a flip`,
      );
    } else if (cboreDet) {
      const rec = cboreDet.record;
      const start = cboreDet.layerStartDepthMm;
      const name =
        `DRILL_D${fmt(h.dia)}_D${fmt(rec.hole_depth_mm)}_START${fmt(start)}`;
      addLayer(name, "drill", start, rec.hole_depth_mm,
        [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
          diameter: pyRound(h.dia, 3),
          centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
          ...(cboreDet.counterboreDrillLayer
            ? { depends_on: cboreDet.counterboreDrillLayer }
            : {}),
        });
      flags.push(
        `DRILL FROM SURFACE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) opens on the counterbore floor Z ${fmt(cboreDet.openingZMm)} — ${cboreDet.counterboreDrillLayer ?? "counterbore"} faces it down first (start depth ${fmt(start)} mm), then drill ${fmt(rec.hole_depth_mm)} mm from there`,
      );
    } else if (h.kind === "thru") {
      const name = `DRILL_D${fmt(h.dia)}_THRU`;
      addLayer(name, "drill", 0.0, thickness, [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
        diameter: pyRound(h.dia, 3),
        centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
      });
    } else if (h.kind === "blind_top") {
      const depth = zmax - h.z0;
      const name = `DRILL_D${fmt(h.dia)}_D${fmt(depth)}`;
      addLayer(name, "drill", 0.0, depth, [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
        diameter: pyRound(h.dia, 3),
        centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
      });
    } else if (h.kind === "internal" && pocketFloorLayer.has(pyRound(h.z1, 3))) {
      const pk = holeOnPocketFloor(h);
      if (pk === null) {
        flags.push(
          `HOLE NOT ON POCKET FLOOR (${h.kind}): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)} — its Z matches the ${pocketFloorLayer.get(pyRound(h.z1, 3))} floor but the hole is not inside any pocket at that floor, so it opens on a face the classifier cannot identify — no toolpath emitted`,
        );
        continue;
      }
      const surf = pocketLayerName(pk);
      const depth = h.z1 - h.z0;
      const start = zmax - h.z1;
      const name = `DRILL_D${fmt(h.dia)}_D${fmt(depth)}_START${fmt(start)}`;
      addLayer(name, "drill", start, depth, [{ kind: "circle", c: { x: h.cx, y: h.cy }, r: h.dia / 2 }], {
        diameter: pyRound(h.dia, 3),
        centre: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
        depends_on: surf,
      });
      const key = `${pyRound(h.dia, 3)},${pyRound(h.z1, 3)},${surf}`;
      if (!surfaceFlags.has(key)) {
        surfaceFlags.add(key);
        flags.push(
          `DRILL FROM SURFACE: dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) opens on the Z ${fmt(h.z1)} face — ${surf} faces it down first (start depth ${fmt(start)} mm), then drill ${fmt(depth)} mm from there`,
        );
      }
    } else if (h.kind === "blind_bottom") {
      // Second-side drill (v428bottomcensus): opens on the
      // bottom face by construction — censused with dia,
      // centre, footprint and depth from the bottom face.
      bottomFeatures.push({
        type: "drill",
        side: "bottom",
        footprint_mm: [
          pyRound(h.cx - h.dia / 2, 3),
          pyRound(h.cy - h.dia / 2, 3),
          pyRound(h.cx + h.dia / 2, 3),
          pyRound(h.cy + h.dia / 2, 3),
        ],
        depth_mm: pyRound(h.z1 - h.z0, 3),
        floor_z_mm: pyRound(h.z1, 3),
        centre_mm: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
        dia_mm: pyRound(h.dia, 3),
      });
      flags.push(
        `HOLE NOT FROM TOP (blind_bottom): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)}, depth ${fmt(h.z1 - h.z0)} from the bottom face — second-side drill, no toolpath emitted in this setup; cut as second-side work after a flip`,
      );
    } else if (
      h.kind === "internal" &&
      bottomFeatures.some(
        (f) =>
          f.type === "pocket" &&
          Math.abs(f.floor_z_mm - h.z0) < 0.05 &&
          h.cx >= f.footprint_mm[0] &&
          h.cx <= f.footprint_mm[2] &&
          h.cy >= f.footprint_mm[1] &&
          h.cy <= f.footprint_mm[3],
      )
    ) {
      // Second-side drill opening on a bottom pocket's
      // ceiling (v428bottomcensus): the evidence is the
      // censused pocket floor at the hole's bottom Z with the
      // centre inside its footprint. An internal hole with no
      // such evidence (enclosed void, unidentified face) is
      // NOT named second-side — it keeps the generic flag
      // below, since neither setup may reach it.
      bottomFeatures.push({
        type: "drill",
        side: "bottom",
        footprint_mm: [
          pyRound(h.cx - h.dia / 2, 3),
          pyRound(h.cy - h.dia / 2, 3),
          pyRound(h.cx + h.dia / 2, 3),
          pyRound(h.cy + h.dia / 2, 3),
        ],
        depth_mm: pyRound(h.z1 - h.z0, 3),
        floor_z_mm: pyRound(h.z1, 3),
        centre_mm: [pyRound(h.cx, 3), pyRound(h.cy, 3)],
        dia_mm: pyRound(h.dia, 3),
        start_depth_mm: pyRound(h.z0 - zmin, 3),
      });
      flags.push(
        `HOLE NOT FROM TOP (internal): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)}, opens on the second-side pocket floor Z ${fmt(h.z0)} — second-side drill, depth ${fmt(h.z1 - h.z0)} from that floor, no toolpath emitted in this setup; cut as second-side work after a flip`,
      );
    } else {
      flags.push(
        `HOLE NOT FROM TOP (${h.kind}): dia ${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)} — no toolpath emitted`,
      );
    }
  }

  // Pockets shallow -> deep (suppression was decided in the
  // pre-pass above, so the drill loop already knows which floors
  // exist).
  for (const p of pockets) {
    if (p.suppressed) continue;
    const name = pocketLayerName(p);
    // V4.17: a floor-filleted pocket's layer carries the WALL
    // outline (the floor outline expanded outward by the fillet
    // radius) — the generator cuts the wall at the outline, so a
    // floor outline would leave a ledge around the pocket above
    // the fillet. v427bullnoseislandbase: each outer segment
    // expands by its OWN attributed radius (0 for a sharp
    // segment; an island-only fillet expands nothing here), and
    // the island outlines shrink by theirs in the inner-wire
    // loop below. When the outline cannot be expanded (a spline
    // the offsetter cannot carry), the floor outline stands and
    // the flag names it — never silent. filletRc (the min
    // radius across both boundaries) is the bull-nose tool
    // radius the est carries.
    let segs = p.segs;
    let poly = p.poly;
    const fillet = floorFilletByPocket.get(p);
    const filletRc = fillet?.min;
    if (fillet !== undefined) {
      const outerDs = p.segs.map(
        (_, i) => fillet.outerSegR[i] ?? fillet.legacyOuterR ?? 0,
      );
      if (outerDs.some((d) => d > 0)) {
        const expanded = expandPocketOutline(p.segs, p.poly, outerDs);
        if (expanded) {
          segs = expanded.segs;
          poly = expanded.poly;
        } else {
          const outerMax = Math.max(...outerDs);
          flags.push(
            `POCKET OUTLINE NOT EXPANDED (${name}): floor fillet R${fmt(outerMax)} mm, but the floor outline carries a spline the offsetter cannot expand — the layer keeps the floor outline, so the wall stands ${fmt(outerMax)} mm inside the model above the fillet`,
          );
        }
      }
      if (fillet.max - fillet.min > 0.001) {
        flags.push(
          `FLOOR FILLET RADII DIFFER (${name}): radii R${fmt(fillet.min)}–R${fmt(fillet.max)} mm — each boundary outline moves by its own radius, but the bull-nose finish is R${fmt(fillet.min)} (the tightest), so larger fillets are cut to the R${fmt(fillet.min)} profile, not the modelled radius`,
        );
      }
    }
    const xs = poly.map((pt) => pt.x);
    const ys = poly.map((pt) => pt.y);
    const notches = pocketNotches(segs, poly);
    // v426hairpintipouter: this outline's convex tangent
    // arcs (filletedTipArcs), emitted only when present on
    // the merged est and this loop's ring record — the
    // estimator adds back (2*tan(theta/2) - theta) *
    // min(d, r) per arc to the miter-shrink contour/ring
    // lengths. Sweep/radius at 6 dp: near theta = pi the
    // add-back coefficient's slope is tan^2(theta/2), so
    // 3 dp rounding would move the contour by ~0.1 mm on a
    // hairpin tip.
    const pocketTips = filletedTipArcs(segs).map(
      ([theta, r]) => [pyRound(theta, 6), pyRound(r, 6)] as [number, number],
    );
    // This loop's collapse + slit width (v426nonrect-
    // slitwidth), computed once for the loop_rings
    // record below: collapse is the bisection result
    // rounded UP to 3 dp (ceil — rounding down could
    // skip a ring-forming loop), 9999 when the loop
    // never collapses; min_width_mm rides only on a
    // slit-capable outline (slitMinWidthMm).
    const ringCollapseMm = (() => {
      const geom = classSegsToGeomSegs(segs, poly);
      if (!geom) return 9999;
      const c = loopCollapseMm({ layer: "", segs: geom, closed: true }, poly);
      return Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
    })();
    const ringMinWidthMm = slitMinWidthMm(segs, poly, ringCollapseMm);
    const extra: {
      floor_z: number;
      depth_total: number;
      depends_on?: string;
      est: LayerEstimate;
    } = {
      floor_z: pyRound(p.z, 3),
      depth_total: pyRound(p.depth, 3),
      est: {
        // Exact area/min_width/perimeter (V4.26
        // descriptor3dp): min_width is read first by the
        // pocket fits/overcut gate and the rough-finish
        // gate, and at 3 dp a just-too-narrow width rounds
        // up to the threshold and admits the tool (mw
        // 6.8496 -> 6.85 admits EM6.35, estPocket 16.737 s
        // vs 29.575 s at the exact largest fitting tool);
        // area/perimeter price the contour/MRR linearly.
        // Ring/island/child perimeters below are exact
        // for the same reason. Bbox/shrink exact too
        // (V4.26 descriptorbbox3dp): the island side-gap
        // clip reads bbox sides against dia - 0.01 and
        // shrink prices perim - shrink*d / gates the bay
        // admission; at 3 dp both flip at their boundary.
        // Depth stays 3 dp: it is the layer cut_depth
        // record the generator flies zLevels off, so
        // passes(depth_mm) matches the flown levels.
        // The whole layer-Z record (start/cut/floor/
        // total/thickness, every est depth_mm) stays
        // 3 dp by decision (V4.26 layerzexact): the
        // flown Z grid is 3 dp (moves/entry r3, post
        // mm 3 dp), and exact depth flips the level
        // count only within 0.0005 mm above a stepdown
        // multiple, where the extra level posts within
        // 0.001 mm of the previous — a full extra pass
        // for <= 0.0005 mm of floor (estPocket 183.544
        // exact vs 124.769 flown at depth 6.0004;
        // layer_z_precision.test.ts).
        area_mm2: poly.length ? Math.abs(polyArea(poly)) : 0.0,
        min_width_mm: poly.length
          ? Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
          : 0.0,
        depth_mm: pyRound(p.cut, 3),
        perimeter_mm: segsPerimeter(segs),
        corner_radius_mm: pocketCornerRadius(segs),
        // V4.17: only present when the floor is filleted — an
        // absent field (not null) keeps the parity manifests
        // byte-identical for the fillet-less corpus.
        ...(filletRc !== undefined ? { floor_fillet_radius_mm: filletRc } : {}),
        bbox_mm: poly.length
          ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
          : null,
        shrink: loopShrink(poly),
        ...(pocketTips.length > 0 ? { tip_arcs: pocketTips } : {}),
        // V4.24: the corner angles, in wire order — the
        // estimator's ring-feed factor input (ringFeedFactor
        // reads angles[-1]). Always present, matching V3
        // (which emits the key on every pocket est, [] for a
        // lone circle); the parity reference manifests predate
        // the field, so this is a re-baseline the parent
        // verifies — see battery_v424 §1.
        corner_angles_deg: pocketCornerAngles(segs),
        // v426bayclipmirror: exact bay-outer record, only
        // when the outline is the rect + semicircular bay
        // form (absent otherwise — parity manifests and
        // non-bay layers byte-identical).
        ...(() => {
          const bay = pocketBayOuter(segs);
          return bay ? { bay_outer_mm: bay } : {};
        })(),
        notches,
        // Filled-outline tangent arcs (v426filledtipaddback):
        // estPocketFilled's ring lengths add the per-arc
        // add-back on the filled perimeter. Conditional
        // emission (only when non-empty — a notch-bearing
        // outline whose spliced form certifies tangent arcs)
        // keeps notch-less / arc-less records byte-identical.
        ...(() => {
          const tips = filledTipArcs(segs, poly);
          return tips.length > 0
            ? {
                filled_tip_arcs: tips.map(
                  ([theta, r]) => [pyRound(theta, 6), pyRound(r, 6)] as [number, number],
                ),
              }
            : {};
        })(),
        // v426filledkinkedarc: kinked filled-arc record when
        // the spliced outline has one (conditional emission —
        // tangent/notch-less ests stay byte-identical).
        ...filledKinkFields(segs, poly),
        // V4.24 ringfit: this outline's own ring-fit record —
        // the per-loop geometry the estimator needs to price
        // the bottom-level flat. The merged layer concatenates
        // the records (mergeLayerEstimate, like notches), so a
        // multi-loop layer carries one record per loop in
        // classifier order. collapse_mm is the bisection result
        // rounded UP to 3 dp (ceil — rounding down could skip
        // a ring-forming loop); a degenerate loop that never
        // collapses is capped at 9999, i.e. never skipped.
        // V4.16 pocket start_mm: this loop's DESIGN start
        // (loopStartMm, the same function the F6 through-cut
        // `loops` records use) — the estimator prices the
        // inter-loop rapids from the cutting loops' starts.
        // The generator rapids to the ring-0 start (offset
        // inward by genWallOff); the design start is within
        // wallOff of it, negligible at 50 mm/s (D0.60: design
        // path 126.358 vs motion 127.32, ret exact — battery
        // _v424pocket_starts §1.3). Emitted only when known
        // (V4.17 pattern); without it the estimator keeps the
        // nominal 10 mm approach.
        loop_rings: [
          {
            perim_mm: segsPerimeter(segs),
            shrink: loopShrink(poly),
            ...(pocketTips.length > 0 ? { tip_arcs: pocketTips } : {}),
            notches,
            // v426polypocketbands: a poly outline's collapse
            // + bands on the flown chord loop; geom as today.
            ...(() => {
              const polyFields = polyPocketCollapseFields(segs, poly);
              if (polyFields) return polyFields;
              const geom = classSegsToGeomSegs(segs, poly);
              if (!geom) return { collapse_mm: 9999 };
              const c = loopCollapseMm({ layer: "", segs: geom, closed: true }, poly);
              return {
                collapse_mm: Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999,
              };
            })(),
            ...trimEventsField(segs, poly),
            ...collapseBandsField(segs, poly),
            ...(sqdiscsplitWidthMm(segs) !== null
              ? { sqdiscsplit_width_mm: sqdiscsplitWidthMm(segs)! }
              : {}),
            ...(sqdiscmultisplitWidthMm(segs) !== null
              ? { sqdiscmultisplit_width_mm: sqdiscmultisplitWidthMm(segs)! }
              : {}),
            // Subset-filled collapse steps
            // (v426partialfillcollapse): one collapse per
            // diameter boundary at which a notch joins the
            // filled set, bisected on that subset's bridged
            // outline — the generator offsets the subset
            // outline, so its rings stop there, inside
            // min(bbox)/2 on partial-fill forms (L-4+8
            // EM6.35 subset collapse 5.001, 1 ring flown vs
            // 7 marched). Same bisection/ceil/9999
            // convention as collapse_mm; emitted only on
            // notch-carrying loops (V4.17 pattern), so
            // notch-less parity records stay byte-identical.
            ...(notches.length
              ? (() => {
                  const steps = pocketFilledCollapseSteps(segs, poly);
                  if (!steps.length) return {};
                  return {
                    filled_collapse_steps_mm: steps.map(
                      (step): [number, 0 | 1, number] => {
                        const fpoly = step.segs.map((sg) => segEnds(sg)[0]);
                        const geom = classSegsToGeomSegs(step.segs, fpoly);
                        if (!geom) return [step.boundary_mm, step.inclusive, 9999];
                        const c = loopCollapseMm(
                          { layer: "", segs: geom, closed: true }, fpoly);
                        return [
                          step.boundary_mm,
                          step.inclusive,
                          Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999,
                        ];
                      },
                    ),
                  };
                })()
              : {}),
            ...(ringMinWidthMm !== null ? { min_width_mm: ringMinWidthMm } : {}),
            // This loop's own width (v426pocketringwidth):
            // starts as the bbox min side (the est value
            // above), then takes the same two gap folds the
            // layer est gets — outline narrowest passage
            // below, island annulus in the inner-wire loop —
            // so min over rings == est.min_width_mm. A
            // degenerate loop (width rounds to 0) emits
            // nothing: absent, never a width to divide by.
            ...(poly.length &&
            pyRound(
              Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)),
              3,
            ) > 0
              ? {
                  min_width_mm: pyRound(
                    Math.min(
                      Math.max(...xs) - Math.min(...xs),
                      Math.max(...ys) - Math.min(...ys),
                    ),
                    3,
                  ),
                }
              : {}),
            ...(loopStartMm(segs) !== null ? { start_mm: loopStartMm(segs)! } : {}),
            // v426ringbboxemit: this loop's own bbox on EVERY
            // pocket ring (was island loops only,
            // v426loopislandattr) — the merged layer bbox is
            // the union over loops, so per-loop clip proof
            // and stripped-record host inference
            // (islandhostinfer §4.3) need every loop's sides
            // to exclude non-host loops by containment.
            // Exact form (V4.26 descriptorbbox3dp), like
            // the est bbox; the layout translation shifts
            // any ring bbox unrounded. A degenerate empty
            // poly emits nothing.
            ...(poly.length
              ? {
                  bbox_mm: [
                    Math.min(...xs),
                    Math.min(...ys),
                    Math.max(...xs),
                    Math.max(...ys),
                  ] as [number, number, number, number],
                }
              : {}),
            ...tangMixFields(segs, poly),
            // V4.24 E3 entry/exit redesign + V4.26 exitanchor:
            // this outline's entry anchor — the outward normal
            // and offset direction v at the design loop's
            // start (the generator's ring 0 starts at
            // start - wallOff*v; ring starts march along v,
            // so the exit is the innermost ring's start). E3
            // reads rings[0] for the entry and rings[last]
            // for the exit (start_mm is the same loopStartMm
            // value the pocket port emits above). Absent when
            // the normal cannot be determined (E3 falls back
            // to the centroid).
            ...(() => {
              const [, u] = loopStartOutwardMm(segs, poly);
              if (u === null) return {};
              const v = loopOffsetDirMm(segs, poly);
              return v === null ? { outward_mm: u } : { outward_mm: u, offset_mm: v };
            })(),
            // v426filledtrimknots: filled-loop trim knots for
            // the ledge-filled pocket branch (conditional).
            ...filledTrimField(segs, poly, notches),
          },
        ],
      },
    };
    if (p.parent !== null) {
      extra.depends_on = pocketLayerName(p.parent);
    }
    // Narrowest passage of the outline (B24 kookabus fix): a
    // tab narrower than the bbox width makes the bbox min width
    // a lie — fold the gap in, like the island gap below, or
    // the planner assigns a tool that cannot enter the tab and
    // the generator emits zero rings for the pocket.
    const gap = pocketNarrowestGap(segs, poly);
    if (gap !== null) {
      // Unrounded fold (V4.26 descriptor3dp): the gap is
      // the fit width the gate reads — rounding it up to
      // a threshold admits a tool that cannot enter.
      extra.est.min_width_mm = Math.min(extra.est.min_width_mm ?? 0, gap);
      // The ring record takes the same fold
      // (v426pocketringwidth) — only when it carries a width
      // already; a degenerate ring stays widthless rather
      // than inventing the gap as its whole width. A fold
      // rounding to 0 drops the key for the same reason.
      const ring0 = extra.est.loop_rings?.[0];
      if (ring0?.min_width_mm !== undefined) {
        const folded = pyRound(Math.min(ring0.min_width_mm, gap), 3);
        if (folded > 0) ring0.min_width_mm = folded;
        else delete ring0.min_width_mm;
      }
    }
    // The inradius — the ring-forming width for non-rectangular
    // outlines (V3's _triangle_inradius / _pocket_inradius, F14
    // mismatch, D49.00). A rectangle's inradius is min_width/2
    // exactly (its area fills the bbox), so only non-rectangular
    // outlines need measuring; small ones only (bbox area <= 200
    // mm^2 bounds the 0.1 mm grid). Large thin triangles are
    // analytic (r = A/s), exact and O(1), so they are measured at
    // any bbox size. Folded by min on merge (the tightest loop
    // governs the layer's tool). The estimator's no-ring guard
    // reads it (single-loop layers only).
    const inrTri = triangleInradius(segs, poly);
    if (inrTri !== null) {
      extra.est.inradius_mm = inrTri;
    } else {
      const bw = Math.max(...xs) - Math.min(...xs);
      const bh = Math.max(...ys) - Math.min(...ys);
      const areaAbs = poly.length ? Math.abs(polyArea(poly)) : 0.0;
      if (bw > 0 && bh > 0 && bw * bh <= 200.0 && areaAbs < 0.99 * bw * bh) {
        const inr = pocketInradius(segs, poly);
        if (inr !== null) extra.est.inradius_mm = inr;
      }
    }
    addLayer(name, "pocket", p.start, p.cut, segs, extra);
    // Inner wires of the pocket floor: a hole opening or a
    // deeper pocket's opening is a void below the floor
    // (already tooled); an ISLAND is material rising above the
    // floor (a rib / boss) and must be preserved — its outline
    // goes into the DXF layer so VCarve pockets around it, and
    // a child pocket nested inside an island gets its outline
    // added too (BRA-8).
    const islandPolys: Pt[][] = [];
    // V4.24 slice 8: the island-branch inputs for the
    // estimator — one record per island (V3's island_recs).
    // A record is appended only when its start AND outward
    // normal are both known; an incomplete record is skipped
    // (the estimator's guard requires islands.length to match
    // island_count, so the layer falls back to the MRR).
    const islandRecs: IslandRecord[] = [];
    // v426loopislandattr: this pocket's index into the merged
    // layer's loop_rings — its own record was appended by the
    // addLayer above (merge concatenates in classifier order)
    // and the island addLayers below carry no est, so the
    // index is stable across the inner-wire loop. The island
    // records carry it as loop_index so the finish estimator
    // can attribute a clipped loop on a merged multi-loop
    // layer (finishclipprice §4.2).
    const loopIndex =
      (layers[layerIndex.get(name)!]?.est.loop_rings?.length ?? 0) - 1;
    for (let wi = 0; wi < p.inner.length; wi++) {
      // The floor inner wire as classified; an island's outline
      // is shrunk to the island wall below (island-base fillet),
      // so the explained-wire checks and the flat-floor channel
      // width keep reading the original wire while the island
      // records / DXF carry the shrunk one.
      const innerSegsOrig = p.inner[wi]!;
      const innerPolyOrig = p.innerPolys[wi]!;
      let innerSegs = innerSegsOrig;
      let innerPoly = innerPolyOrig;
      if (!innerPoly.length) continue;
      const cx = innerPoly.reduce((s, pt) => s + pt.x, 0) / innerPoly.length;
      const cy = innerPoly.reduce((s, pt) => s + pt.y, 0) / innerPoly.length;
      let explained: string | null = null;
      for (const q of pockets) {
        // F13 circles: only a DEEPER pocket explains a floor inner
        // wire. A shallower pocket with the same outline is the
        // island rising through this floor (the blue disc inside
        // the annulus), so its outline must stay in this layer.
        if (q === p || !q.poly.length || q.depth <= p.depth) continue;
        if (sameBbox(innerPoly, q.poly)) {
          explained = "pocket";
          break;
        }
      }
      if (explained === null) {
        const ixs = innerPoly.map((pt) => pt.x);
        const iys = innerPoly.map((pt) => pt.y);
        for (const h of holes) {
          if (
            Math.abs(cx - h.cx) < 0.1 &&
            Math.abs(cy - h.cy) < 0.1 &&
            Math.abs(Math.max(...ixs) - Math.min(...ixs) - h.dia) < 0.1 &&
            Math.abs(Math.max(...iys) - Math.min(...iys) - h.dia) < 0.1
          ) {
            explained = "hole";
            break;
          }
        }
      }
      if (explained === null) {
        // Pocket-floor countersink opening
        // (v428bottomcountersink): the floor inner wire
        // is the flown cone's opening circle — owned by
        // the COUNTERSINK_POCKET layer, never an island
        // the pocket clears around.
        const ixs = innerPoly.map((pt) => pt.x);
        const iys = innerPoly.map((pt) => pt.y);
        if (
          countersinkDetections.some(
            (det) =>
              det.edge === "pocket_floor" &&
              Math.abs(det.openingZMm - p.z) < 0.05 &&
              Math.abs(cx - det.cx) < 0.1 &&
              Math.abs(cy - det.cy) < 0.1 &&
              Math.abs(Math.max(...ixs) - Math.min(...ixs) - det.topDiaMm) < 0.2 &&
              Math.abs(Math.max(...iys) - Math.min(...iys) - det.topDiaMm) < 0.2,
          )
        ) {
          explained = "countersink";
        }
      }
      if (explained === null && wireIsIsland(kernel, solid, innerPoly, p.z)) {
        explained = "island";
        // Island-base floor fillet (v427bullnoseislandbase): the
        // floor inner wire sits one fillet radius OUTSIDE the
        // island wall (the fillet's floor tangent), so the layer
        // outline shrinks inward by each segment's own island
        // radius to the wall — unshrunk, the pocket clears only
        // to the tangent and leaves a ledge ring around the
        // island above the fillet (stock_extra). A sharp island
        // base (no attributed radius) does not move. When the
        // outline cannot shrink (spline), the floor wire stands
        // and the flag names it — never silent.
        const innerDs = innerSegsOrig.map(
          (_, i) => -(fillet?.innerSegR.get(wi)?.[i] ?? 0),
        );
        if (innerDs.some((d) => d < 0)) {
          const shrunk = expandPocketOutline(innerSegsOrig, innerPolyOrig, innerDs);
          if (shrunk) {
            innerSegs = shrunk.segs;
            innerPoly = shrunk.poly;
          } else {
            const innerMax = Math.max(...innerDs.map((d) => -d));
            flags.push(
              `ISLAND OUTLINE NOT SHRUNK (${name}): island-base fillet R${fmt(innerMax)} mm, but the island floor outline carries a spline the offsetter cannot shrink — the layer keeps the floor outline, so a ${fmt(innerMax)} mm ledge ring stands around the island above the fillet`,
            );
          }
        }
        islandPolys.push(innerPoly);
        // v426notchgap: the TRUE island-to-wall gap, exact
        // (V4.26 notchwallgapexact: the 3 dp floor flipped
        // the dia - 0.01 / hairline gates, census in
        // notch_wall_gap_precision.test.ts). It
        // rides the island record (the planner's won't-fly
        // finish guard reads it) and folds into min_width
        // below, subsuming the bbox side gap at a reentrant
        // wall (L-notch bbox 14 / true 6).
        const wallGapRaw = islandWallGapMm(segs, innerSegs);
        const wallGap = Number.isFinite(wallGapRaw)
          ? wallGapRaw
          : null;
        // v426wallgapface: the outer line segment attaining
        // that gap, when one does — the estimator's step-edge
        // guard reads it so a qualifying sibling away from
        // the proving face no longer prices the phantom
        // (wallgapphantom §4.1). An arc/circle/poly proving
        // wall emits the tangent segment at the proving
        // point instead (v426arcwallface); null emits nothing
        // and prices as today.
        const wallGapFace = wallGap !== null
          ? islandWallGapFaceMm(segs, innerSegs)
          : null;
        // v426facesharingexact: the attaining interval +
        // face-end trims, so a face-sharing sibling whose
        // shortened step interval leaves attaining island
        // on the uniform ring tail no longer prices.
        const wallGapClip = wallGapFace !== null
          ? islandWallGapClipMm(segs, innerSegs) ?? islandWallGapArcClipMm(segs, innerSegs)
          : null;
        // v426arcsecondchannel: the arc/circle second
        // channel's gap + tangent face, so a sub-dia arc
        // channel proves its clip even when a sibling step
        // edge rescues the proving channel. A narrower line
        // second channel emits null here (that record is
        // v426secondchannelrecord's, stacked beside this).
        const wallGapSecondArc = wallGap !== null
          ? islandWallGapSecondArcMm(segs, innerSegs)
          : null;
        // v426thirdchannel: the third channel's gap/face/
        // attaining interval, so a sub-dia channel on a third
        // face proves its clip even when sibling step edges
        // rescue both recorded channels.
        const wallGapThird = wallGap !== null
          ? islandWallGapThirdMm(segs, innerSegs)
          : null;
        // v426sharedsteprecord: proven shared-step pairs on
        // the proving face against deeper pockets sharing
        // it, so the planner can admit the non-rectangular
        // step rescue the rect-fill proof cannot. A
        // floor-filleted sibling is measured on its
        // fillet-expanded wall outline, the outline its
        // layer carries (v426sharedstepfillet); a spline
        // filleted sibling still skips (null region).
        const sharedStep = wallGapClip !== null
          ? islandSharedStepMm(segs, innerSegs, pockets
              .filter((q) => q !== p && !q.suppressed &&
                q.depth > p.depth && q.poly.length > 2)
              .map((q) => sharedStepSiblingRegion(
                q.segs, q.poly, islandWallPolys(q),
                outerFloorFilletRc(q)))
              .filter((r): r is SharedStepRegion => r !== null))
          : null;
        // v426islandthicknessfield: the island region's
        // reach from the wall — separates the hairline
        // island (reach < 0.01, finish flies behind it)
        // from the thick one at gap <= 0.01 (clips), which
        // wall_gap_mm alone cannot.
        const wallReach = islandWallReachMm(segs, innerSegs, innerPoly, poly);
        // v426arcsweepextent: the proving arc's sweep/extent
        // when the face is the tangent form on an arc/circle
        // wall, so the estimator can prove a partial arc
        // share (whole-or-never overcut) from sibling bboxes.
        const wallGapArc = wallGapFace !== null
          ? islandWallGapArcMm(segs, innerSegs)
          : null;
        // v426profilesteprecord: proven shared-step pairs
        // on the proving face against profile/filleted
        // siblings — through-cut slots (interior = removal;
        // the outer silhouette is not a region, census
        // flies 0) and deeper filleted pockets measured on
        // their EXPANDED wall outline (the flown outline;
        // the floor poly flies 0). Gated on the clip record
        // so arc/tangent proving faces emit nothing. At
        // stack this unions with v426sharedsteprecord's
        // deeper-pocket pairs + planner reader (same record
        // shape, disjoint region sources).
        const profileStep = wallGapClip !== null
          ? (() => {
              const fo = islandWallGapFaceOtherMm(segs, innerSegs);
              if (fo === null) return null;
              const regions = profileFilletedStepRegions({
                throughCutPolys: throughCuts.map((tc) => tc.poly),
                filletedDeeper: pockets
                  .filter((q) => q !== p && !q.suppressed &&
                    q.depth > p.depth && floorFilletByPocket.has(q))
                  .map((q) => {
                    const outerRc = outerFloorFilletRc(q);
                    return {
                      // Island-only fillet: the outer outline
                      // already is the wall (identity), never
                      // expanded by the island radius.
                      expandedPoly: outerRc === undefined
                        ? q.poly
                        : expandPocketOutline(q.segs, q.poly, outerRc)?.poly ?? null,
                      innerPolys: islandWallPolys(q),
                    };
                  }),
              });
              return islandStepPairsMm(
                fo.face, fo.otherGapMm, { x: cx, y: cy }, regions,
              );
            })()
          : null;
        // v426curvedprovingwall: curved proving-wall reach
        // witness, only beside a recorded gap in
        // [0.001, 0.01] (exact tangency flies, never earns
        // one); null emits nothing and prices as today.
        const curvedWitness = wallGap !== null &&
            wallGap >= 0.001 && wallGap <= 0.01
          ? islandCurvedReachWitnessMm(segs, innerSegs, innerPoly)
          : null;
        // v426reachfaceproof: at a hairline gap, the reach
        // witness (region point + proving face) so the
        // estimator can prove a thick island clipped
        // unconditionally, step ring or not. Hairline
        // islands and curved proving walls emit nothing.
        const reachWitness = wallGap !== null && wallGap <= 0.01
          ? islandReachWitnessMm(segs, innerSegs, innerPoly)
          : null;
        // v426secondchannelrecord: the second channel's
        // gap/face/attaining interval, so a sub-dia channel
        // on another face proves its clip even when a sibling
        // step edge rescues the proving channel.
        const wallGapSecond = wallGap !== null
          ? islandWallGapSecondMm(segs, innerSegs)
          : null;
        // Composition (arcsecondchannel + thirdchannel):
        // wall_gap2_* carries the narrower of the line/arc
        // second channels; when the arc wins, the line
        // second is the third channel (islandWallGapThirdMm
        // excludes it as the presumed second, so without
        // this it would go unrecorded).
        const wallGapThirdEff =
          wallGapSecondArc !== null && wallGapSecond !== null &&
          wallGapSecondArc.gap < wallGapSecond.gap
            ? wallGapSecond
            : wallGapThird;
        // V4.24 slice 8: the island's record for the estimator
        // — perimeter (the contour length is perim +
        // 2*pi*toolR), bbox (the blocked-interval model), start
        // and outward normal at the start (the contour's entry
        // point is start + toolR * outward).
        const [istart, iout] = loopStartOutwardMm(innerSegs, innerPoly);
        if (istart !== null && iout !== null) {
          const ixs = innerPoly.map((pt) => pt.x);
          const iys = innerPoly.map((pt) => pt.y);
          islandRecs.push({
            perim_mm: segsPerimeter(innerSegs),
            bbox_mm: [
              Math.min(...ixs),
              Math.min(...iys),
              Math.max(...ixs),
              Math.max(...iys),
            ],
            start_mm: istart,
            outward_mm: iout,
            ...(wallGap !== null ? { wall_gap_mm: wallGap } : {}),
            ...(wallReach !== null ? { wall_reach_mm: wallReach } : {}),
            ...(wallGapFace !== null
              ? {
                  wall_gap_face_mm: [...wallGapFace] as
                    [number, number, number, number],
                }
              : {}),
            ...(wallGapClip !== null
              ? { wall_gap_clip_mm: wallGapClip }
              : {}),
            ...(sharedStep !== null || profileStep !== null
              ? { shared_step_mm: [...(sharedStep ?? []), ...(profileStep ?? [])] }
              : {}),
            ...(wallGapArc !== null
              ? { wall_gap_arc_mm: wallGapArc }
              : {}),
            ...(reachWitness !== null
              ? { reach_witness_mm: reachWitness }
              : {}),
            ...(curvedWitness !== null
              ? { curved_reach_witness_mm: curvedWitness }
              : {}),
            ...(wallGapSecond !== null &&
            (wallGapSecondArc === null || wallGapSecond.gap <= wallGapSecondArc.gap)
              ? {
                  wall_gap2_mm: wallGapSecond.gap,
                  wall_gap2_face_mm: [...wallGapSecond.face] as
                    [number, number, number, number],
                  ...(wallGapSecond.clip !== null
                    ? { wall_gap2_clip_mm: wallGapSecond.clip }
                    : {}),
                }
              : {}),
            ...(wallGapSecondArc !== null &&
            (wallGapSecond === null || wallGapSecondArc.gap < wallGapSecond.gap)
              ? {
                  wall_gap2_mm: wallGapSecondArc.gap,
                  wall_gap2_face_mm: [...wallGapSecondArc.face] as
                    [number, number, number, number],
                }
              : {}),
            ...(wallGapThirdEff !== null
              ? {
                  wall_gap3_mm: wallGapThirdEff.gap,
                  wall_gap3_face_mm: [...wallGapThirdEff.face] as
                    [number, number, number, number],
                  ...(wallGapThirdEff.clip !== null
                    ? { wall_gap3_clip_mm: wallGapThirdEff.clip }
                    : {}),
                }
              : {}),
            ...(loopIndex >= 0 ? { loop_index: loopIndex } : {}),
            // v426islandsteinerconcave: the exact outward
            // contour factor + vanish offset, so the estimator
            // prices perim + F*d (not Steiner) and no contour
            // at all past the notch pinch.
            ...islandContourFields(innerSegs, innerPoly),
            // v426kinkislandjoins: outward kink joins on the
            // island outline, so the estimator can subtract
            // the sharp sum's kink excess from contour_factor
            // (v426islandsteinerconcave) in the emission
            // window. Empty (tangent/rect/circle) emits
            // nothing and prices as today.
            ...(() => {
              const kj = islandKinkJoinsOut(innerSegs);
              return kj.length ? { kink_joins_out: kj } : {};
            })(),
            // v426discclipislandshape: the island outline for
            // the estimator's ring clip, emitted only when the
            // record proves neither circle nor rectangle (the
            // disc model is exact / shape-true there) and the
            // stream is small — a 40x16 slit island in a
            // circular outer priced -43.520 s under the disc
            // model (islandchordprice §4.1).
            ...(() => {
              const iw = Math.max(...ixs) - Math.min(...ixs);
              const ih = Math.max(...iys) - Math.min(...iys);
              const per = segsPerimeter(innerSegs);
              const tol = Math.max(0.01, 0.002 * per);
              const provenCircle =
                Math.abs(iw - ih) <= Math.max(0.01, 0.002 * iw) &&
                Math.abs(per - Math.PI * iw) <= tol;
              const provenRect =
                iw > 0 && ih > 0 && Math.abs(per - 2 * (iw + ih)) <= tol;
              if (provenCircle || provenRect || innerSegs.length > 32) return {};
              const polyPts = innerSegs.reduce(
                (n, sg) => n + (sg.kind === "poly" ? sg.pts.length : 0),
                0,
              );
              if (polyPts > 128) return {};
              return { clip_outline: outlineSegRecords(innerSegs) };
            })(),
          });
        }
        addLayer(name, "pocket", p.start, p.cut, innerSegs);
        // The island narrows the pocket: fold the narrowest
        // annulus gap into the layer's fit width. The bbox gap
        // reads the ORIGINAL floor wires (outer floor outline to
        // island floor wire): with floor fillets that is the
        // flat-floor channel width (wall channel minus both
        // radii), the tool-fit width the planner prices on —
        // shrinking the island outline to its wall must not
        // widen it. The true wall-to-wall gap (wallGap, on the
        // expanded/shrunk outlines) stays in the fold so a
        // degenerate bbox measurement can never widen the fit
        // width either.
        const oxs = p.poly.map((pt) => pt.x);
        const oys = p.poly.map((pt) => pt.y);
        const ixs = innerPolyOrig.map((pt) => pt.x);
        const iys = innerPolyOrig.map((pt) => pt.y);
        const bboxGap = Math.min(
          Math.min(...ixs) - Math.min(...oxs),
          Math.max(...oxs) - Math.max(...ixs),
          Math.min(...iys) - Math.min(...oys),
          Math.max(...oys) - Math.max(...iys),
        );
        // A zero gap (island touching the wall) does not fold —
        // min_width 0 would refuse the whole pocket; the
        // planner's wall_gap_mm guard refuses the won't-fly
        // finish instead.
        const gap = Math.min(bboxGap, wallGap ?? Infinity);
        // A proven hairline island (reach < 0.01) is not a
        // channel: the finish ring passes behind it, so its
        // gap does not fold — folding 0.004 left no tool
        // fitting the pocket at all (v426islandthickness-
        // field). Thick/absent reach folds as before.
        if (gap > 0 && !(wallReach !== null && wallReach < 0.01)) {
          const rec = layers[layerIndex.get(name)!]!;
          if (rec.est.min_width_mm !== undefined) {
            rec.est.min_width_mm = Math.min(rec.est.min_width_mm, gap);
          }
          // The carrying loop's ring record takes the same
          // annulus fold (v426pocketringwidth), so the ring
          // width is the annulus the pocket actually clears,
          // not the outer bbox. Only when the ring already
          // carries a width — absent stays absent, never
          // invented from the gap alone.
          const ring =
            loopIndex >= 0 ? rec.est.loop_rings?.[loopIndex] : undefined;
          if (ring?.min_width_mm !== undefined) {
            const folded = pyRound(Math.min(ring.min_width_mm, gap), 3);
            if (folded > 0) ring.min_width_mm = folded;
            else delete ring.min_width_mm;
          }
        }
        flags.push(
          `POCKET ISLAND at floor Z ${fmt(p.z)} — a rib/boss rises above the floor inside the pocket outline; its outline is in the DXF as an island and the pocket clears around it (verify the island in VCarve)`,
        );
      }
      if (explained === null) {
        flags.push(
          `POCKET INNER WIRE at floor Z ${fmt(p.z)} (island / hole through floor) — check report, inner wire not auto-tooled`,
        );
      }
    }
    // V4.23: record the island count on the pocket's est (only
    // when nonzero — the V4.17 conditional-emission pattern, so
    // the parity manifests stay byte-identical for island-less
    // pockets). The estimator's else-branch span/feed guards
    // read it: an island pocket's rings clip into runs and are
    // never dropped, so no inter-ring span applies. Same
    // post-hoc mutation pattern as the min_width fold above.
    // V4.24 slice 8: accumulate, don't overwrite (V3's rule —
    // two pockets sharing one layer each add their islands;
    // the slice-3 post-hoc assignment overwrote the first
    // pocket's count). The island-branch inputs ride the same
    // block: the per-island records, and the outer loop's
    // start + winding (V3's merge rule: keep only when
    // identical across merged pockets, else drop — the island
    // model then falls back to the MRR).
    if (islandPolys.length > 0) {
      const rec = layers[layerIndex.get(name)!]!;
      rec.est.island_count = (rec.est.island_count ?? 0) + islandPolys.length;
      // v426windingtombstone: a tombstoned list stays null
      // (count still sums) — appending would resurrect a
      // subset as the union.
      rec.est.islands =
        rec.est.islands === null
          ? null
          : [...(rec.est.islands ?? []), ...islandRecs];
      // (Ring bbox_mm is emitted at ring creation for every
      // pocket loop — v426ringbboxemit; no island post-hoc.)
      const s = loopStartMm(segs);
      const w = loopCcw(segs, poly);
      // v426startmmresurrect: disagreement tombstones to
      // null instead of deleting — deletion let a third
      // island pocket resurrect its own start as the
      // merged layer's proven common start (A/B/A, A/B/C).
      // A tombstone (or hostile prior start) never
      // resurrects from a later pocket; an unknown start
      // on this pocket (s null/implausible, unreachable
      // for a non-empty island outline) makes the common
      // start unproven the same way. Agreeing pockets
      // stand exact.
      if (s === null || !plausibleRecordPoint(s)) {
        rec.est.start_mm = null;
      } else if (rec.est.start_mm === undefined) {
        rec.est.start_mm = s;
      } else if (
        !plausibleRecordPoint(rec.est.start_mm) ||
        rec.est.start_mm[0] !== s[0] ||
        rec.est.start_mm[1] !== s[1]
      ) {
        rec.est.start_mm = null;
      }
      if (w !== null) {
        // v426windingtombstone: disagreement tombstones to
        // null; a tombstone never resurrects from a later
        // pocket sharing the layer.
        if (rec.est.winding_ccw === undefined) rec.est.winding_ccw = w;
        else if (rec.est.winding_ccw !== null && rec.est.winding_ccw !== w) {
          rec.est.winding_ccw = null;
        }
      }
    }
    // A child pocket nested inside an island needs its outline
    // in the parent's layer, or the slab above the child's start
    // would never be cleared.
    // V4.24 slice 8: the child outlines are the parent layer's
    // second ring set — the island model prices their rings, so
    // each child contributes a record (bbox / perimeter /
    // shrink / start of its outline as added to this layer).
    // Accumulated like the islands (a merged layer's list is
    // the union of its pockets' children).
    const childRecs: ChildOuterRecord[] = [];
    for (const q of pockets) {
      if (q.parent !== p || !q.segs.length) continue;
      const qc = q.face.center;
      if (islandPolys.some((ipoly) => pointInPolygon(qc.x, qc.y, ipoly))) {
        addLayer(name, "pocket", p.start, p.cut, q.segs);
        const cstart = loopStartMm(q.segs);
        if (cstart !== null && q.poly.length) {
          // The child's collapse + slit width, computed
          // once for the record below (v426nonrectslit-
          // width; collapse convention at the field).
          const childCollapseMm = (() => {
            const geom = classSegsToGeomSegs(q.segs, q.poly);
            if (!geom) return 9999;
            const c = loopCollapseMm({ layer: "", segs: geom, closed: true }, q.poly);
            return Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
          })();
          const childMinWidthMm = slitMinWidthMm(q.segs, q.poly, childCollapseMm);
          const cxs = q.poly.map((pt) => pt.x);
          const cys = q.poly.map((pt) => pt.y);
          childRecs.push({
            bbox_mm: [
              Math.min(...cxs),
              Math.min(...cys),
              Math.max(...cxs),
              Math.max(...cys),
            ],
            perimeter_mm: segsPerimeter(q.segs),
            shrink: loopShrink(q.poly),
            start_mm: cstart,
            // v426steinerchild: the child's collapse distance,
            // the loop_rings convention (bisection, ceil 3 dp,
            // 9999 never-collapses) — estFinish prices no wall
            // contour when collapse <= toolR, the ring the
            // generator skips as tool_too_large.
            // v426polypocketbands: poly child collapse +
            // bands on the flown chord loop; geom as today.
            ...(() => {
              const polyFields = polyPocketCollapseFields(q.segs, q.poly);
              if (polyFields) return polyFields;
              const geom = classSegsToGeomSegs(q.segs, q.poly);
              if (!geom) return { collapse_mm: 9999 };
              const c = loopCollapseMm({ layer: "", segs: geom, closed: true }, q.poly);
              return {
                collapse_mm: Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999,
              };
            })(),
            ...collapseBandsField(q.segs, q.poly),
            ...(childMinWidthMm !== null ? { min_width_mm: childMinWidthMm } : {}),
            ...(sqdiscsplitWidthMm(q.segs) !== null
              ? { sqdiscsplit_width_mm: sqdiscsplitWidthMm(q.segs)! }
              : {}),
            ...(sqdiscmultisplitWidthMm(q.segs) !== null
              ? { sqdiscmultisplit_width_mm: sqdiscmultisplitWidthMm(q.segs)! }
              : {}),
            // v426fillednotchchild: the child's own notches —
            // the generator fills a slot narrower than the tool
            // before offsetting, so a ring can form on the
            // filled outline where the raw collapse above is
            // at/below the wall offset; without the notch data
            // the estimator's collapse skip prices that child
            // at zero. Conditional emission (only when
            // non-empty) keeps notch-less records byte-identical.
            ...(() => {
              const cnotches = pocketNotches(q.segs, q.poly);
              return {
                ...(cnotches.length > 0 ? { notches: cnotches } : {}),
                // v426filledtrimknots: filled-loop trim knots
                // for the filled child contour (conditional).
                ...filledTrimField(q.segs, q.poly, cnotches),
              };
            })(),
            // v426filledtipaddback: the child's filled-outline
            // tangent arcs — the filled-child finish contour
            // and island ring set add the per-arc add-back.
            // Conditional emission, like notches above.
            ...(() => {
              const tips = filledTipArcs(q.segs, q.poly);
              return tips.length > 0
                ? {
                    filled_tip_arcs: tips.map(
                      ([theta, r]) => [pyRound(theta, 6), pyRound(r, 6)] as [number, number],
                    ),
                  }
                : {};
            })(),
            // v426filledkinkedarc: the child's kinked
            // filled-arc record (conditional emission, like
            // notches above).
            ...filledKinkFields(q.segs, q.poly),
            ...tangMixFields(q.segs, q.poly),
            // v426hairpinsteiner: a forming hairpin child's
            // arc-regime contour factor + flip radius, emitted
            // only when a hairpin junction flips within plan
            // tool radii (hairpinArcFactor) — estFinish prices
            // perimeter - factor*toolR past the flip instead
            // of the Steiner fallback that under-priced the
            // spike-body contour 87.852 vs flown 104.88. dMin
            // rounds UP (ceil 3 dp, the collapse convention):
            // applying the arc form a hair late under-prices
            // by a hair; applying it before the flip would
            // price an excursion the generator does not fly.
            ...(() => {
              const h = hairpinArcFactor(q.poly);
              return h === null
                ? trimEventsField(q.segs, q.poly)
                : {
                    hairpin_factor: pyRound(h.factor, 3),
                    hairpin_dmin_mm: Math.ceil(h.dMin * 1000) / 1000,
                  };
            })(),
            // v426concavefilletednotch: a concave filleted
            // notch child's effective shrink (concave tangent
            // arcs at their sweep, concaveNotchShrink) —
            // loopShrink's absolute value is not the contour
            // baseline there (signed sum negative: Steiner
            // 86.220 vs flown 78.250), so estFinish prices
            // perimeter - signed_shrink*toolR. Emitted only
            // when a concave tangent arc carries the factor;
            // notch-less records stay byte-identical.
            ...(() => {
              const f = concaveNotchShrink(q.segs);
              if (f === null) return {};
              // v426signedfilledruns: with candidate notches,
              // also emit the all-candidate filled outline's
              // collapse (filled_collapse_mm, ceil 3dp) —
              // filledChildRuns bounds its signed run model
              // by it. Omitted when no notches / spliced
              // outline does not convert / never collapses.
              // HEAD signed_shrink stays unrounded.
              const spliced = spliceCandidateNotches(q.segs, q.poly);
              if (spliced.notches.length === 0) return { signed_shrink: f };
              const geom = classSegsToGeomSegs(spliced.spliced, q.poly);
              if (!geom) return { signed_shrink: f };
              const c = loopCollapseMm(
                { layer: "", segs: geom, closed: true },
                q.poly,
              );
              return Number.isFinite(c)
                ? {
                    signed_shrink: f,
                    filled_collapse_mm: Math.ceil(c * 1000) / 1000,
                  }
                : { signed_shrink: f };
            })(),
            // v426hairpinfilletedtip: a filleted hairpin tip's
            // signed tangent arcs (concave inner-corner fillets
            // negative), emitted only when present
            // (filletedTipArcs) — estFinish adds back
            // (2*tan(theta/2) - theta) * min(toolR, r) per
            // convex arc and the same signed term at toolR
            // uncapped per concave arc, on the miter-shrink
            // contour. Sweep/radius at
            // 6 dp: near theta = pi the add-back coefficient's
            // slope is tan^2(theta/2), so 3 dp rounding would
            // move the contour by ~0.1 mm on a hairpin tip.
            ...(() => {
              const tips = filletedTipArcs(q.segs);
              return tips.length === 0
                ? {}
                : {
                    tip_arcs: tips.map(
                      ([theta, r]) => [pyRound(theta, 6), pyRound(r, 6)] as [number, number],
                    ),
                  };
            })(),
            // v426kinkedjunctiondetour: a kinked arc junction
            // (scallop mouth / kinked notch arc / kinked tip)
            // flies neither the linear shrink contour nor the
            // tangent-arc forms — emit kink_base + kink_arcs
            // (kinkedChildContour) only when a kinked junction
            // is present, so tangent/sharp child records stay
            // byte-identical and the siblings' forms are
            // untouched. Angles 6 dp, radius/lengths 3 dp.
            ...(() => {
              const k = kinkedChildContour(q.segs);
              return k === null
                ? {}
                : {
                    kink_base: pyRound(k.base, 3),
                    kink_arcs: k.arcs.map(
                      ([theta, r, dIn, dOut, lenIn, lenOut]) =>
                        [
                          pyRound(theta, 6),
                          pyRound(r, 3),
                          pyRound(dIn, 6),
                          pyRound(dOut, 6),
                          pyRound(lenIn, 3),
                          pyRound(lenOut, 3),
                        ] as [number, number, number, number, number, number],
                    ),
                  };
            })(),
            // v426childoutlinecontain: the child's own outline
            // segs — the proven outline model shape-true host
            // containment needs (an island in a non-rect
            // child's bbox corner outside the outline
            // child-hosted on bbox containment alone). Emitted
            // only when the stored fields prove neither rect
            // (start at a bbox corner, perim 2(w+h), shrink 8)
            // nor circle (square bbox, perim pi*w) — those
            // containments are already shape-true and their
            // records stay byte-identical.
            ...(() => {
              const cw = Math.max(...cxs) - Math.min(...cxs);
              const ch = Math.max(...cys) - Math.min(...cys);
              const per = segsPerimeter(q.segs);
              const atCorner =
                (Math.abs(cstart[0] - Math.min(...cxs)) <= 0.01 ||
                  Math.abs(cstart[0] - Math.max(...cxs)) <= 0.01) &&
                (Math.abs(cstart[1] - Math.min(...cys)) <= 0.01 ||
                  Math.abs(cstart[1] - Math.max(...cys)) <= 0.01);
              const provenRect =
                cw > 0 && ch > 0 && atCorner &&
                Math.abs(per - 2 * (cw + ch)) <= 0.01 &&
                Math.abs(loopShrink(q.poly) - 8) <= 0.01;
              const provenCircle =
                cw > 0 && Math.abs(cw - ch) <= 0.01 &&
                Math.abs(per - Math.PI * cw) <= 0.05;
              return provenRect || provenCircle
                ? {}
                : { outline_segs: outlineSegRecords(q.segs) };
            })(),
          });
        }
      }
    }
    if (childRecs.length > 0) {
      const rec = layers[layerIndex.get(name)!]!;
      rec.est.child_outers =
        rec.est.child_outers === null
          ? null
          : [...(rec.est.child_outers ?? []), ...childRecs];
    }
  }

  // V-carve layers (v428vcarvedetect): one per detected
  // tapered-wall pocket, on the top OPENING outline. The est
  // carries the suggested bit (angle + dia, dia sized so the
  // generator's flat depth hMax is the modelled floor) and
  // the flat-clearing stats measured from the opening loop
  // the same way the fixture builder measures them
  // (vcarveFlatStats on the flat endmill's stepover + the
  // V-bit strip band), so the planner prices the flown
  // clearing. A stats failure leaves the est unmeasured
  // (the estimator's area fallback) — the layer still flies.
  // With the inlay pair opted in (v428inlaypair) the same
  // builder measures the male plug layer (mirrored opening
  // inset by the glue gap, start depth applied).
  const vcarveEst = (
    segs: ClassSeg[],
    poly: Pt[],
    bitAngleDeg: number,
    bitDiaMm: number,
    depthMm: number,
    layerName: string,
  ): LayerEstimate => {
    const ob = segsBbox(segs);
    const est: LayerEstimate = {
      area_mm2: Math.abs(polyArea(poly)),
      min_width_mm: Math.min(ob[2] - ob[0], ob[3] - ob[1]),
      depth_mm: pyRound(depthMm, 3),
      perimeter_mm: segsPerimeter(segs),
      bbox_mm: ob,
      loop_count: 1,
      vbit_angle_deg: bitAngleDeg,
      vbit_dia_mm: pyRound(bitDiaMm, 3),
    };
    const gap = pocketNarrowestGap(segs, poly);
    if (gap !== null) {
      est.min_width_mm = Math.min(est.min_width_mm ?? 0, gap);
    }
    try {
      const settings = toolplanSettings(
        opts.toolplan ?? ({} as ToolplanConfig),
      );
      const flatDia = vcarveFlatEndmillDiaMm(bitDiaMm, settings);
      const geomSegs =
        classSegsToGeomSegs(segs, poly) ??
        (segs.length === 1 && segs[0]!.kind === "circle"
          ? [
              {
                kind: "arc" as const,
                c: segs[0]!.c,
                r: segs[0]!.r,
                a0: 0,
                a1: 2 * Math.PI,
                ccw: true,
              },
            ]
          : null);
      if (geomSegs !== null) {
        const loop = { layer: layerName, segs: geomSegs, closed: true };
        const toolR = bitDiaMm / 2;
        const ridgeStep =
          2 * 0.05 * Math.tan(((bitAngleDeg / 2) * Math.PI) / 180);
        const r3 = (v: number) => Math.round(v * 1000) / 1000;
        if (flatDia !== null) {
          const flatTool = makeEndmill(flatDia, settings);
          const inset = toolR + flatDia / 2;
          const flat = vcarveFlatStats(loop, toolR, flatTool.stepover_mm, {
            rasterInsetMm: inset,
            boundaryLobes: true,
          });
          const strip = vcarveFlatStats(loop, toolR, ridgeStep, {
            rasterInsetMm: toolR,
            maxInsetMm: inset,
            boundaryLobes: true,
          });
          est.flat_endmill_dia_mm = flatDia;
          est.flat_feed_mm = r3(flat.feedMm);
          est.flat_plunges = flat.plunges;
          est.flat_across_mm = r3(flat.acrossMm);
          est.flat_boundary_feed_mm = r3(flat.boundaryFeedMm);
          est.flat_boundary_plunges = flat.boundaryPlunges;
          est.flat_strip_feed_mm = r3(strip.feedMm);
          est.flat_strip_plunges = strip.plunges;
          est.flat_strip_across_mm = r3(strip.acrossMm);
        } else {
          const flat = vcarveFlatStats(loop, toolR, ridgeStep, {
            boundaryLobes: true,
          });
          est.flat_feed_mm = r3(flat.feedMm);
          est.flat_plunges = flat.plunges;
          est.flat_across_mm = r3(flat.acrossMm);
          est.flat_boundary_feed_mm = r3(flat.boundaryFeedMm);
          est.flat_boundary_plunges = flat.boundaryPlunges;
        }
      }
    } catch {
      // Unmeasured est: the estimator's fallback prices it.
    }
    return est;
  };
  for (const det of vcarveDetections) {
    const p = det.pocket;
    const est = vcarveEst(
      det.openingSegs, det.openingPoly,
      det.bitAngleDeg, det.bitDiaMm, p.depth, det.layerName,
    );
    // Same depth, different bit: never merge two bits into
    // one layer — the second detection takes an angle suffix.
    let name = det.layerName;
    let maleName: string | null = null;
    const existing = layers.find((l) => l.layer === name);
    if (
      existing &&
      (existing.est.vbit_angle_deg !== det.bitAngleDeg ||
        Math.abs((existing.est.vbit_dia_mm ?? 0) - det.bitDiaMm) > 0.001)
    ) {
      name = inlay
        ? `${det.layerName.replace(/_FEMALE$/, "")}_A${det.bitAngleDeg}_FEMALE`
        : `${det.layerName}_A${det.bitAngleDeg}`;
      det.layerName = name;
    }
    if (inlay) {
      // Hostile pair parameters against THIS pocket refuse
      // by name — never a guessed plug.
      if (inlay.start_depth_mm >= p.depth) {
        throw new CamwiseError(
          "inlay_pair_start_depth_too_deep",
          `inlay_pair_start_depth_too_deep: vcarve.inlay.start_depth_mm ${fmt(inlay.start_depth_mm)} mm >= pocket depth ${fmt(p.depth)} mm — the plug taper would never start`,
          1,
        );
      }
      if (inlay.plug_stock_mm <= p.depth) {
        throw new CamwiseError(
          "inlay_pair_plug_stock_too_thin",
          `inlay_pair_plug_stock_too_thin: vcarve.inlay.plug_stock_mm ${fmt(inlay.plug_stock_mm)} mm <= pocket depth ${fmt(p.depth)} mm — no backing would remain on the plug`,
          1,
        );
      }
      const tanWall = Math.tan((det.wallAngleDeg * Math.PI) / 180);
      const proud = inlay.start_depth_mm - inlay.glue_gap_mm / tanWall;
      if (proud < -1e-9) {
        throw new CamwiseError(
          "inlay_pair_start_depth_too_shallow",
          `inlay_pair_start_depth_too_shallow: vcarve.inlay.start_depth_mm ${fmt(inlay.start_depth_mm)} mm with glue gap ${fmt(inlay.glue_gap_mm)} mm at wall angle ${pyFormatFixed(det.wallAngleDeg, 1)} deg seats the plug ${fmt(-proud)} mm below flush, never proud — raise start_depth_mm to at least ${fmt(inlay.glue_gap_mm / tanWall)} mm or shrink glue_gap_mm`,
          1,
        );
      }
      const pairRecord = (role: "female" | "male") => ({
        role,
        glue_gap_mm: pyRound(inlay.glue_gap_mm, 3),
        start_depth_mm: pyRound(inlay.start_depth_mm, 3),
        plug_stock_mm: pyRound(inlay.plug_stock_mm, 3),
        pocket_depth_mm: pyRound(p.depth, 3),
        proud_mm: pyRound(Math.max(0, proud), 3),
      });
      est.inlay_pair = pairRecord("female");
      // Male plug outline: the opening mirrored about its
      // bbox centre (x), inset by the glue gap.
      const ob = segsBbox(det.openingSegs);
      const cx = (ob[0] + ob[2]) / 2;
      const mx = (x: number) => 2 * cx - x;
      const mirroredSegs: ClassSeg[] = det.openingSegs.map((s) => {
        if (s.kind === "line") {
          return {
            kind: "line" as const,
            p1: { x: mx(s.p1.x), y: s.p1.y },
            p2: { x: mx(s.p2.x), y: s.p2.y },
          };
        }
        if (s.kind === "arc") {
          return {
            kind: "arc" as const,
            c: { x: mx(s.c.x), y: s.c.y },
            r: s.r,
            a0: 180 - s.a1,
            a1: 180 - s.a0,
          };
        }
        if (s.kind === "circle") {
          return {
            kind: "circle" as const,
            c: { x: mx(s.c.x), y: s.c.y },
            r: s.r,
          };
        }
        return {
          kind: "poly" as const,
          pts: s.pts.map((q) => ({ x: mx(q.x), y: q.y })),
        };
      });
      const mirroredPoly = det.openingPoly.map((q) => ({ x: mx(q.x), y: q.y }));
      let maleSegs: ClassSeg[];
      let malePoly: Pt[];
      if (inlay.glue_gap_mm === 0) {
        maleSegs = mirroredSegs;
        malePoly = mirroredPoly;
      } else if (
        mirroredSegs.length === 1 && mirroredSegs[0]!.kind === "circle"
      ) {
        const c = mirroredSegs[0]!;
        const r = c.r - inlay.glue_gap_mm;
        if (!(r > 0)) {
          throw new CamwiseError(
            "inlay_pair_glue_gap_too_large",
            `inlay_pair_glue_gap_too_large: glue gap ${fmt(inlay.glue_gap_mm)} mm collapses the plug outline (opening radius ${fmt(c.r)} mm)`,
            1,
          );
        }
        maleSegs = [{ kind: "circle", c: c.c, r }];
        malePoly = mirroredPoly.map((q) => ({
          x: c.c.x + (q.x - c.c.x) * (r / c.r),
          y: c.c.y + (q.y - c.c.y) * (r / c.r),
        }));
      } else {
        const geomSegs = classSegsToGeomSegs(mirroredSegs, mirroredPoly);
        if (geomSegs === null) {
          throw new CamwiseError(
            "inlay_pair_outline_unsupported",
            `inlay_pair_outline_unsupported: the v-carve opening outline carries spline/poly segments the plug offset cannot inset by the glue gap — no male plug guessed`,
            1,
          );
        }
        const lobes = offsetLoopAll(
          { layer: "", segs: geomSegs, closed: true },
          -inlay.glue_gap_mm,
        );
        if (lobes.length !== 1 || !lobes[0]!.length) {
          throw new CamwiseError(
            "inlay_pair_glue_gap_too_large",
            `inlay_pair_glue_gap_too_large: glue gap ${fmt(inlay.glue_gap_mm)} mm ${lobes.length === 0 ? "collapses" : `splits into ${lobes.length} lobes`} the plug outline — shrink glue_gap_mm`,
            1,
          );
        }
        const lobe = lobes[0]!;
        maleSegs = lobe.map((s): ClassSeg =>
          s.kind === "line"
            ? { kind: "line", p1: s.p1, p2: s.p2 }
            : {
                kind: "arc",
                c: s.c,
                r: s.r,
                a0: ((s.ccw ? s.a0 : s.a1) * 180) / Math.PI,
                a1: ((s.ccw ? s.a1 : s.a0) * 180) / Math.PI,
              },
        );
        malePoly = loopPoints({ segs: lobe });
      }
      maleName = name.replace(/_FEMALE$/, "_MALE");
      const maleDepth = p.depth - inlay.start_depth_mm;
      const maleBitDia =
        2 * maleDepth * Math.tan(((det.bitAngleDeg / 2) * Math.PI) / 180);
      const maleEst = vcarveEst(
        maleSegs, malePoly,
        det.bitAngleDeg, maleBitDia, maleDepth, maleName,
      );
      maleEst.inlay_pair = pairRecord("male");
      addLayer(name, "vcarve", 0, p.depth, det.openingSegs, {
        floor_z: pyRound(p.z, 3),
        depth_total: pyRound(p.depth, 3),
        est,
      });
      addLayer(maleName, "vcarve", inlay.start_depth_mm, maleDepth, maleSegs, {
        floor_z: pyRound(p.z, 3),
        depth_total: pyRound(p.depth, 3),
        est: maleEst,
      });
      flags.push(
        `inlay_pair: ${name} (female pocket, depth ${fmt(p.depth)} mm) + ${maleName} (male plug, mirrored opening inset by glue gap ${fmt(inlay.glue_gap_mm)} mm, start depth ${fmt(inlay.start_depth_mm)} mm, plug stock ${fmt(inlay.plug_stock_mm)} mm, backing ${fmt(inlay.plug_stock_mm - p.depth)} mm) — cut the male on separate plug stock, never in the female stock; the plug seats proud ${fmt(Math.max(0, proud))} mm with the same glue space under its flat, sand flush after glue-up`,
      );
    } else {
      addLayer(name, "vcarve", 0, p.depth, det.openingSegs, {
        floor_z: pyRound(p.z, 3),
        depth_total: pyRound(p.depth, 3),
        est,
      });
    }
  }

  // Chamfer layers (v428chamferdetect top,
  // v428chamfersideb bottom): on the chamfer's edge
  // contour; the generator offsets the V-bit axis
  // outward so the cone lands on the chamfer faces. The
  // est carries the measured chamfer record + the
  // config/crib bit (never invented). cut_depth/est depth
  // is height + tip margin (the tip flies that far below
  // the top face); floor_z is the chamfer bottom.
  for (const det of chamferDetections) {
    const ob = segsBbox(det.segs);
    addLayer(
      det.layerName,
      "chamfer",
      0,
      det.heightMm + det.tipMarginMm,
      det.segs,
      {
        floor_z: pyRound(
          det.edge === "bottom" ? zmin + det.heightMm : zmax - det.heightMm, 3,
        ),
        depth_total: pyRound(det.heightMm + det.tipMarginMm, 3),
        est: {
          area_mm2: Math.abs(polyArea(det.poly)),
          min_width_mm: Math.min(ob[2] - ob[0], ob[3] - ob[1]),
          depth_mm: pyRound(det.heightMm + det.tipMarginMm, 3),
          // Partial span: the flown axis length is the
          // span, not the full contour perimeter.
          perimeter_mm: det.partial
            ? det.partial.span_length_mm
            : segsPerimeter(det.segs),
          bbox_mm: ob,
          loop_count: 1,
          vbit_angle_deg: det.toolAngleDeg,
          vbit_dia_mm: pyRound(det.toolDiaMm, 3),
          chamfer_edge: {
            width_mm: pyRound(det.widthMm, 3),
            height_mm: pyRound(det.heightMm, 3),
            face_angle_from_vertical_deg: pyRound(det.faceAngleDeg, 3),
            included_angle_deg: pyRound(det.includedDeg, 3),
            tip_margin_mm: pyRound(det.tipMarginMm, 3),
            contour_source: det.partial
              ? `partial ${det.partial.kind} chamfer span measured from the solid`
              : det.ring
                ? `circular ${det.edge === "bottom" ? "bottom " : ""}${det.ring} chamfer ring cone face`
                : `${det.edge} face outer wire`,
            edge: det.edge,
            tool_source: det.toolSource,
            ...(det.ring
              ? {
                  ring: det.ring,
                  centre_mm: [pyRound(det.cx!, 3), pyRound(det.cy!, 3)] as [number, number],
                  contour_radius_mm: pyRound(det.contourRadiusMm!, 3),
                  wall_radius_mm: pyRound(det.wallRadiusMm!, 3),
                }
              : {}),
            ...(det.partial ? { partial: det.partial } : {}),
          },
        },
      },
    );
  }


  // Countersink layers (v428countersinkfly top,
  // v428bottomcountersink bottom/pocket-floor): opening
  // circles + hole-axis centres; the generator plunges
  // the V-bit on each centre to the cone apex from the
  // opening plane (start_depth = pocket depth for a
  // pocket-floor cone, 0 at the top/bottom face; a
  // bottom layer flies mirrored in side B). Same-spec
  // holes merge into one layer (centres append, est
  // folds). floor_z is the cone narrow end.
  for (const det of countersinkDetections) {
    const topR = det.topDiaMm / 2;
    addLayer(
      det.layerName,
      "countersink",
      det.startDepthMm,
      det.apexDepthMm,
      [{ kind: "circle", c: { x: det.cx, y: det.cy }, r: topR }],
      {
        centre: [pyRound(det.cx, 3), pyRound(det.cy, 3)],
        diameter: pyRound(det.topDiaMm, 3),
        floor_z: pyRound(
          det.edge === "bottom" || det.edge === "bottom_pocket_floor"
            ? det.openingZMm + det.depthMm
            : det.openingZMm - det.depthMm,
          3,
        ),
        depth_total: pyRound(det.startDepthMm + det.apexDepthMm, 3),
        ...(det.dependsOn ? { depends_on: det.dependsOn } : {}),
        est: {
          area_mm2: Math.PI * topR * topR,
          min_width_mm: pyRound(det.topDiaMm, 3),
          depth_mm: pyRound(det.apexDepthMm, 3),
          perimeter_mm: 2 * Math.PI * topR,
          bbox_mm: [
            pyRound(det.cx - topR, 3), pyRound(det.cy - topR, 3),
            pyRound(det.cx + topR, 3), pyRound(det.cy + topR, 3),
          ],
          loop_count: 1,
          vbit_angle_deg: det.toolAngleDeg,
          vbit_dia_mm: pyRound(det.toolDiaMm, 3),
          countersink: {
            hole_dia_mm: pyRound(det.holeDiaMm, 3),
            top_dia_mm: pyRound(det.topDiaMm, 3),
            depth_mm: pyRound(det.depthMm, 3),
            included_angle_deg: pyRound(det.includedDeg, 3),
            apex_depth_mm: pyRound(det.apexDepthMm, 3),
            tool_source: det.toolSource,
            ...(det.edge !== "top"
              ? {
                  edge: det.edge,
                  opening_z_mm: pyRound(det.openingZMm, 3),
                }
              : {}),
          },
        },
      },
    );
  }

  // Thread milling layers (v428threadmilling top,
  // v428bottomthreadmilling bottom,
  // v428pocketfloorthread pocket floor): major-diameter
  // circles + hole-axis centres; the generator helices
  // the recorded thread mill on each centre after the
  // drill (and countersink), before the profile — a
  // bottom layer mirrored in the side-B flip setup.
  // Same-spec holes merge into one layer (centres
  // append, est folds). floor_z is the thread bottom
  // (from the opening face); the runout pitch past it
  // rides the record.
  for (const det of threadDetections) {
    const rec = det.record;
    const majorR = rec.major_dia_mm / 2;
    addLayer(
      det.layerName,
      "thread_milling",
      det.layerStartDepthMm,
      rec.thread_depth_mm,
      [{ kind: "circle", c: { x: det.cx, y: det.cy }, r: majorR }],
      {
        centre: [pyRound(det.cx, 3), pyRound(det.cy, 3)],
        diameter: pyRound(rec.major_dia_mm, 3),
        floor_z: pyRound(
          det.edge === "bottom" || det.edge === "bottom_pocket_floor"
            ? det.openingZMm + rec.start_depth_mm + rec.thread_depth_mm
            : det.openingZMm - rec.start_depth_mm - rec.thread_depth_mm,
          3,
        ),
        depth_total: pyRound(det.layerStartDepthMm + rec.thread_depth_mm, 3),
        ...(det.dependsOn ? { depends_on: det.dependsOn } : {}),
        est: {
          area_mm2: Math.PI * majorR * majorR,
          min_width_mm: pyRound(rec.major_dia_mm, 3),
          depth_mm: pyRound(rec.thread_depth_mm, 3),
          perimeter_mm: 2 * Math.PI * majorR,
          bbox_mm: [
            pyRound(det.cx - majorR, 3), pyRound(det.cy - majorR, 3),
            pyRound(det.cx + majorR, 3), pyRound(det.cy + majorR, 3),
          ],
          loop_count: 1,
          thread_milling: rec,
        },
      },
    );
  }

  // Roundover layers (v428roundoverfly top,
  // v428bottomedgesideb bottom,
  // v428pocketholeroundover pocket-top/hole-edge,
  // v428radiusbitroute form route): on the edge contour;
  // the generator flies ball-nose contour passes on the
  // arc centre locus (outward from an outer contour,
  // mirrored through the flip datum for a bottom
  // roundover, inward from the opening for an internal
  // edge), or one radius-bit contour pass at the placed
  // axis offset (outer/bottom only). The est carries the
  // measured roundover record + the config/crib tool
  // (never invented). cut_depth/est depth is the tip
  // depth below the edge face (ball R + ball radius;
  // radius-bit placement tip depth); floor_z is the
  // roundover wall tangent. Ball-route records keep
  // their exact pre-slice shape unless a route
  // comparison/preference was priced; internal records
  // additionally carry measured depth/clearance.
  for (const det of roundoverDetections) {
    const ob = segsBbox(det.segs);
    addLayer(
      det.layerName,
      "roundover",
      det.startDepthMm ?? 0,
      det.depthMm,
      det.segs,
      {
        floor_z: pyRound(
          det.floorZMm ??
            (det.edge === "bottom" || det.edge === "bottom_pocket_top" ||
                det.edge === "bottom_hole"
              ? zmin + det.radiusMm
              : zmax - det.radiusMm), 3,
        ),
        depth_total: pyRound(det.depthMm, 3),
        est: {
          area_mm2: Math.abs(polyArea(det.poly)),
          min_width_mm: Math.min(ob[2] - ob[0], ob[3] - ob[1]),
          depth_mm: pyRound(det.depthMm, 3),
          perimeter_mm: det.partial
            ? det.partial.span_length_mm
            : segsPerimeter(det.segs),
          bbox_mm: ob,
          loop_count: 1,
          roundover: {
            radius_mm: pyRound(det.radiusMm, 3),
            ...(det.route === "ball-nose"
              ? { ball_dia_mm: pyRound(det.ballDiaMm, 3) }
              : {
                  route: "radius-bit" as const,
                  radius_bit: {
                    radius_mm: pyRound(det.bitRadiusMm, 3),
                    dia_mm: pyRound(det.bitDiaMm, 3),
                  },
                  radius_tolerance_mm: det.radiusTolMm,
                }),
            scallop_mm: det.scallopMm,
            passes: det.passes,
            stepover_mm: pyRound(det.stepoverMm, 3),
            contour_source:
              det.partial
                ? `partial ${det.partial.kind} ${det.edge === "bottom_hole" ? "bottom hole-edge" : det.edge === "bottom_pocket_top" ? "bottom pocket-top" : det.edge === "hole" ? "hole-edge" : det.edge === "pocket_floor" ? "pocket-floor" : det.edge === "island_top" ? "island-top" : det.edge === "island_base" ? "island-base" : "pocket-top"} span measured from the solid`
                : det.edge === "pocket_top"
                ? "top face inner wire (pocket opening)"
                : det.edge === "hole"
                  ? "top face inner wire (hole opening)"
                  : det.edge === "bottom_pocket_top"
                    ? "bottom face inner wire (pocket opening)"
                    : det.edge === "bottom_hole"
                      ? "bottom face inner wire (hole opening)"
                      : det.edge === "pocket_floor"
                        ? "pocket floor outline expanded by radius (wall)"
                        : det.edge === "island_top"
                          ? "island top face outline"
                          : det.edge === "island_base"
                            ? "pocket floor inner wire shrunk by radius (island wall)"
                      : `${det.edge} face outer wire`,
            tool_source: det.toolSource,
            edge: det.edge,
            ...(det.internalDepthMm !== undefined
              ? { depth_mm: pyRound(det.internalDepthMm, 3) }
              : {}),
            ...(det.clearanceMm !== undefined
              ? { clearance_mm: pyRound(det.clearanceMm, 3) }
              : {}),
            ...(det.through ? { through: true } : {}),
            ...(det.routeChoice ? { route_choice: det.routeChoice } : {}),
            ...(det.partial ? { partial: det.partial } : {}),
          },
        },
      },
    );
  }

  // Engraving layers (v428engraving, bottom face
  // v428bottomengraving): on the stroke centreline(s)
  // themselves (open segments, side-A frame; a bottom
  // layer mirrors through the flip datum in the
  // generator); the generator flies the recorded tool
  // along them at the measured depth, inset at free
  // ends so the tool disc never overcuts the modeled
  // end wall. The est carries the measured groove
  // record + recorded tool.
  for (const det of engravingDetections) {
    const rec = det.record;
    const segs: ClassSeg[] = [];
    let totalLen = 0;
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const stroke of rec.strokes) {
      totalLen += stroke.length_mm;
      if (stroke.arc) {
        // The contour IS the measured arc centreline
        // (ClassSeg arc angles are degrees, CCW span).
        segs.push({
          kind: "arc",
          c: { x: stroke.arc.centre_mm[0], y: stroke.arc.centre_mm[1] },
          r: stroke.arc.radius_mm,
          a0: stroke.arc.start_deg,
          a1: stroke.arc.end_deg,
        });
      } else {
        for (let i = 0; i + 1 < stroke.points_mm.length; i++) {
          const [ax, ay] = stroke.points_mm[i]!;
          const [bx, by] = stroke.points_mm[i + 1]!;
          segs.push({ kind: "line", p1: { x: ax, y: ay }, p2: { x: bx, y: by } });
        }
      }
      for (const [x, y] of engravingStrokeSamplePoints(stroke)) {
        bx0 = Math.min(bx0, x); by0 = Math.min(by0, y);
        bx1 = Math.max(bx1, x); by1 = Math.max(by1, y);
      }
    }
    const halfW = rec.width_mm / 2;
    addLayer(
      det.layerName,
      "engraving",
      0,
      rec.depth_mm,
      segs,
      {
        floor_z: pyRound(
          rec.face === "bottom" ? zmin + rec.depth_mm : zmax - rec.depth_mm, 3),
        depth_total: pyRound(rec.depth_mm, 3),
        est: {
          area_mm2: pyRound(totalLen * rec.width_mm, 3),
          min_width_mm: rec.width_mm,
          depth_mm: rec.depth_mm,
          perimeter_mm: pyRound(totalLen, 3),
          bbox_mm: [
            pyRound(bx0 - halfW, 3), pyRound(by0 - halfW, 3),
            pyRound(bx1 + halfW, 3), pyRound(by1 + halfW, 3),
          ],
          loop_count: rec.strokes.length,
          ...(rec.tool_kind === "v-bit"
            ? {
                vbit_angle_deg: rec.tool_angle_deg,
                vbit_dia_mm: rec.tool_dia_mm,
              }
            : {}),
          engraving: rec,
        },
      },
    );
  }

  // Through cuts (slots etc.).
  for (const tc of throughCuts) {
    const name = "THROUGH_CUT";
    const tbb = segsBbox(tc.segs);
    // The wire's collapse + slit width for its
    // loop_rings record (v426nonrectslitwidth).
    const tcCollapseMm = (() => {
      const geom = classSegsToGeomSegs(tc.segs, tc.poly);
      if (!geom) return 9999;
      const c = loopCollapseMm({ layer: "", segs: geom, closed: true }, tc.poly);
      return Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
    })();
    const tcMinWidthMm = slitMinWidthMm(tc.segs, tc.poly, tcCollapseMm);
    const tcEst: LayerEstimate = {
      // Exact perimeter/min_width (V4.26 descriptor3dp):
      // the slot fits/overcut gate and tab tiers read
      // them like the pocket descriptors above.
      perimeter_mm: segsPerimeter(tc.segs),
      min_width_mm: Math.min(tbb[2] - tbb[0], tbb[3] - tbb[1]),
      depth_mm: pyRound(thickness, 3),
      // Layer bbox (v426tclayerbbox, throughcutringbbox
      // §4.1): the wire's segsBbox at 3 dp, pocket/profile
      // form; the merge union-folds it across wires. Without
      // it a fresh THROUGH_CUT sibling is step-possible
      // everywhere in estFinish's island guard (30.897 vs
      // 12.203 blocked form) and E3's centroid proxy skips
      // the layer. Stored records without bbox price as
      // before (validBox/plausibleBbox gates unchanged).
      bbox_mm: [pyRound(tbb[0], 3), pyRound(tbb[1], 3), pyRound(tbb[2], 3), pyRound(tbb[3], 3)],
      // Loop shrink (v426estfinish, the pocket pattern): the
      // inward offset contour is perim - shrink*toolR, so
      // estFinish prices the contour the generator flies
      // instead of the centred perimeter. The merge sums
      // shrink across wires, like pockets.
      shrink: loopShrink(tc.poly),
      // v426hairpintipouter: this wire's convex tangent arcs
      // on the merged est and its ring record below (the
      // pocket emission pattern).
      ...(() => {
        const tips = filletedTipArcs(tc.segs);
        return tips.length === 0
          ? {}
          : {
              tip_arcs: tips.map(
                ([theta, r]) => [pyRound(theta, 6), pyRound(r, 6)] as [number, number],
              ),
            };
      })(),
      // Per-loop ring record (v426helicalunequal, helical3d
      // §4.1): this wire's own perimeter + shrink, so
      // estProfile prices the later-level helical delta as
      // the per-loop hypot sum instead of even-splitting the
      // merged contour (hypot convex in perim: unequal loops
      // under-price — kookabus P02's four wires by ~0.148 s).
      // The merge concatenates records across wires, like
      // pockets. notches/collapse carry the pocket
      // conventions (collapse bisection, ceil 3 dp, 9999
      // never-collapses); no start_mm — loops[] below already
      // carries the wire start, and E3's loop_rings read is
      // pocket-gated. No bbox_mm either (v426throughcutringbbox
      // decision record, ringbboxemit §4.1): census on base
      // 19d97c2 found no containment/attribution reader on
      // this surface — estProfile/estFinish helical read
      // perim/shrink only, the island-clip and planner
      // admission reads are pocket-gated (no islands here),
      // E3 reads loops[].start_mm, the generator's lobe /
      // offset_failed path reads geometry loops, stages only
      // translates a bbox if present, and the sibling
      // step-edge guard reads the sibling's LAYER bbox_mm
      // (a far ring bbox on a THROUGH_CUT sibling leaves the
      // pocket clip blocked at 30.897; only a far layer bbox
      // restores 12.203 — through_cut_ring_bbox.test.ts).
      // Emitting would be parity churn without a reader.
      // Revisit when a consumer reads THROUGH_CUT ring bbox
      // for containment/attribution: emit then from tc.poly
      // xs/ys exact (the pocket-island form) in the same
      // slice as that consumer. A THROUGH_CUT layer bbox_mm
      // is a separate decision (step-edge proof + E3
      // centroid proxy + parity), not this field.
      // No collapse_bands_mm here (v426throughcutcollapse-
      // bands decision pin, pinchbandrecord §4.3): pocket /
      // child / island bands price pocket consumers, but no
      // production consumer reads a through-cut collapse
      // value — estProfile/entry/tabs read perim/shrink/
      // starts, estFinish's vanishing proof is pocket-
      // dispatch only, and buildProfile flies offsetLoopAll
      // lobes a band cannot price. Emitting would pay the
      // pinch scan per wire for a dead field. Revisit when
      // a profile finish variant or an estProfile collapse
      // consumer lands; pins in
      // through_cut_collapse_bands.test.ts.
      loop_rings: [
        {
          perim_mm: segsPerimeter(tc.segs),
          shrink: loopShrink(tc.poly),
          ...(() => {
            const tips = filletedTipArcs(tc.segs);
            return tips.length === 0
              ? {}
              : {
                  tip_arcs: tips.map(
                    ([theta, r]) => [pyRound(theta, 6), pyRound(r, 6)] as [number, number],
                  ),
                };
          })(),
          notches: [],
          ...(() => {
            const geom = classSegsToGeomSegs(tc.segs, tc.poly);
            if (!geom) return { collapse_mm: 9999 };
            const loop = { layer: "", segs: geom, closed: true };
            const c = loopCollapseMm(loop, tc.poly);
            const collapse_mm = Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
            // Lobe inradius (v426pinchloberecord): a pinch wire
            // with minDim > tool dia has no min-width vanishing
            // proof and collapse collapses at the neck either
            // way (P02 loop 1 0.443 lobes 0 at EM1.59, P03
            // 0.201 lobes 1); the lobe inradius separates them
            // (0.651 vs 1.349). Conditional emission: only
            // when it can prove vanishing min-width cannot —
            // at/below the largest candidate wall offset
            // (EM12.70 radius 6.35 + 0.5 allowance) and below
            // minDim/2 (a rectangle's inradius is minDim/2 and
            // min-width already proves it). The cap keeps a
            // large flying wire to one offsetLoopAll probe;
            // collapse past the cap means lobes fly there too.
            if (collapse_mm > 6.85) return { collapse_mm };
            const inr = loopLobeInradiusMm(loop, tc.poly, 6.95);
            if (!Number.isFinite(inr)) return { collapse_mm };
            const lobe = Math.ceil(inr * 1000) / 1000;
            const minDim = Math.min(tbb[2] - tbb[0], tbb[3] - tbb[1]);
            return lobe <= 6.85 && lobe < minDim / 2 - 0.005
              ? { collapse_mm, lobe_inradius_mm: lobe }
              : { collapse_mm };
          })(),
          ...trimEventsField(tc.segs, tc.poly),
          ...(sqdiscsplitWidthMm(tc.segs) !== null
            ? { sqdiscsplit_width_mm: sqdiscsplitWidthMm(tc.segs)! }
            : {}),
          ...(sqdiscmultisplitWidthMm(tc.segs) !== null
            ? { sqdiscmultisplit_width_mm: sqdiscmultisplitWidthMm(tc.segs)! }
            : {}),
          // Lobe collapse (v426offsetfailedwire,
          // tabbedlobesplit §4.2): the wall offset at which
          // the trimming offsetter stops producing any lobe
          // for this wire — buildProfile then flies nothing
          // (offset_failed), and estProfile drops the wire
          // from every term instead of charging the merged
          // contour (kookabus P02 EM1.59: all four wires
          // failed, est charged 384 s). Bisected on
          // offsetLoopAll itself (loopLobeCollapseMm); a
          // poly/circle wire has no geom segs, so its
          // densified polygon carries the bisection (the
          // chord form the generator's DXF loop flies).
          lobe_collapse_mm: (() => {
            const geom = classSegsToGeomSegs(tc.segs, tc.poly);
            const segs =
              geom ??
              tc.poly.map((p, i) => ({
                kind: "line" as const,
                p1: p,
                p2: tc.poly[(i + 1) % tc.poly.length]!,
              }));
            if (!segs.length) return 9999;
            const c = loopLobeCollapseMm(
              { layer: "", segs, closed: true },
              tc.poly,
            );
            return Number.isFinite(c) ? Math.ceil(c * 1000) / 1000 : 9999;
          })(),
          ...(tcMinWidthMm !== null ? { min_width_mm: tcMinWidthMm } : {}),
          ...tangMixFields(tc.segs, tc.poly),
        },
      ],
    };
    // Finding-6 start_mm (V4.24, V3's est "loops"): one record per
    // through-cut wire, so the planner prices the inter-loop rapids
    // at the real distances instead of the nominal 10 mm (kookabus
    // P02: the true starts are 121.301 mm of inter-loop path per
    // level, 77.963 mm of level-boundary return — the nominal
    // charges 36.0 s for 180.086 s of real horizontal rapid).
    // The merge branch in addLayer extends "loops" across wires.
    // start_mm is the DESIGN loop's start (V3's _loop_start_mm);
    // the generator rapids to the offset contour's start, within
    // wallOff (0.17 mm here) of it — negligible at 50 mm/s.
    const tcStart = loopStartMm(tc.segs);
    if (tcStart !== null) {
      // V4.26 exitanchor: the offset direction v at the
      // wire's start — E3 prices the contour start at
      // start - wallOff*v, not the raw design start
      // (measured error up to sqrt(2)*toolR at a corner).
      const tcOffset = loopOffsetDirMm(tc.segs, tc.poly);
      tcEst.loops = [
        {
          min_width_mm: Math.min(tbb[2] - tbb[0], tbb[3] - tbb[1]),
          perimeter_mm: segsPerimeter(tc.segs),
          start_mm: tcStart,
          ...(tcOffset !== null ? { offset_mm: tcOffset } : {}),
          // Per-loop shrink (v426loopshrinkrecord,
          // loopsminwidthpartial §4.2): the loop_rings
          // value for this wire, so a loops[]-only record
          // prices contour_i exactly instead of the equal
          // offset share when shrink_i are unequal.
          shrink: pyRound(loopShrink(tc.poly), 3),
          ...(sqdiscsplitWidthMm(tc.segs) !== null
            ? { sqdiscsplit_width_mm: sqdiscsplitWidthMm(tc.segs)! }
            : {}),
          ...(sqdiscmultisplitWidthMm(tc.segs) !== null
            ? { sqdiscmultisplit_width_mm: sqdiscmultisplitWidthMm(tc.segs)! }
            : {}),
        },
      ];
    }
    // Narrowest passage of the outline (V4.24 slice 11): the same
    // B24 fold the pocket path applies (see the pocket block above)
    // -- a tab narrower than the bbox width makes the bbox min width
    // a lie, and the planner assigns a tool that cannot enter the tab
    // (kookabus P02: bbox says 1.438 mm, the tightest neck is 0.361
    // mm, the EM1.59 the bbox picks skips all four loops). V3 does
    // not fold the gap for through-cuts -- its planner picks the tool
    // per loop from the est "loops" array, and V4's through-cut est
    // carries no per-loop widths, so the single tool per layer must
    // be sized from the true narrowest width.
    const tcGap = pocketNarrowestGap(tc.segs, tc.poly);
    if (tcGap !== null) {
      tcEst.min_width_mm = Math.min(tcEst.min_width_mm ?? 0, tcGap);
    }
    // Lobe-split tab pricing (v426tabbedlobesplit): a wire
    // whose narrowest passage undercuts its bbox min
    // dimension pinches — an inward offset wider than the
    // neck splits into lobes and the generator distributes
    // tabs over the lobes, not the wire. Carry the wire's
    // outline so the estimator offsets it at the candidate
    // tool's wallOff and prices the flown distribution.
    // A plain wire (gap = bbox width, a slot) carries
    // nothing; merge pads its null positionally.
    if (tcGap !== null && tcGap < Math.min(tbb[2] - tbb[0], tbb[3] - tbb[1])) {
      tcEst.loop_outlines = [outlineSegRecords(tc.segs)];
    }
    // First-segment records (v426tabbedfirstseg climb +
    // v426grainfirstseg reversed + long axis): this wire's
    // placed-0 diagonal segment forms, measured on the
    // generator contour (firstSegGeomSegs feeds both, so
    // circle/poly forms carry both records). A merge of
    // wires drops all three (mergeLayerEstimate) — a
    // multi-contour layer's placed-0 loops fly flat. Long
    // axis mirrors decideLoopCutDirection (bbox extents,
    // 0.05 mm square tolerance).
    {
      const geom = firstSegGeomSegs(tc.segs, tc.poly);
      const rec = geom
        ? profileFirstSegRecord({ layer: "", segs: geom, closed: true }, false)
        : null;
      if (rec !== null) tcEst.first_seg_mm = rec;
      const rev = geom
        ? profileFirstSegRevRecord({ layer: "", segs: geom, closed: true }, false)
        : null;
      if (rev !== null) tcEst.first_seg_rev_mm = rev;
    }
    // Piecewise first-segment records + long axis
    // (v426firstsegpiecewise): this wire's placed-0
    // diagonal segment form per regime, climb and
    // reversed, measured on the generator contour
    // (profileFirstSegPwRecord). A merge of wires drops
    // all three (mergeLayerEstimate) — a multi-contour
    // layer's placed-0 loops fly flat. Long axis mirrors
    // decideLoopCutDirection (bbox extents, 0.05 mm
    // square tolerance).
    {
      const geom = firstSegGeomSegs(tc.segs, tc.poly);
      if (geom) {
        const loop = { layer: "", segs: geom, closed: true };
        const pw = profileFirstSegPwRecord(loop, false, false);
        if (pw !== null) tcEst.first_seg_pw_mm = pw;
        const revPw = profileFirstSegPwRecord(loop, false, true);
        if (revPw !== null) tcEst.first_seg_rev_pw_mm = revPw;
      }
      const dx = tbb[2] - tbb[0], dy = tbb[3] - tbb[1];
      if (Math.abs(dx - dy) >= 0.05) tcEst.loop_long_axis = dx >= dy ? "x" : "y";
    }
    addLayer(name, "profile", 0.0, thickness, tc.segs, {
      est: tcEst,
    });
    flags.push(
      "THROUGH CUT (slot / through opening with no pocket floor) emitted as THROUGH_CUT — verify it is not a pocket opening",
    );
  }

  // The suggested material is computed in the facing block
  // below (it needs the stock thickness) and reused by the
  // fit check and the manifest.
  let suggestedMaterial: SuggestedMaterial | null = null;

  // Horizontal-edge Ys (V4.16 facing-edgeYs — a verbatim port
  // of facingRaster's collection in lib/execution/toolpaths.ts):
  // the Y of every horizontal line seg, rounded to 1e-6, deduped,
  // sorted ascending. The facing estimator prices the ey ± toolR
  // inset lines from these; the profile est carries them too so
  // the facing fix-up can copy them for an appended facing layer
  // (the B16 area_mm2 pattern). A facing layer carries a single
  // outer loop and no islands, so the profile segs are the whole
  // collection — the generator's island edges have no facing
  // counterpart. Emitted only when non-empty (the V4.17
  // conditional-emission pattern). 6 dp is the record
  // precision by decision (v426edgeys6dp, pinned in
  // edge_ys_precision.test.ts): it is the generator's
  // own collection, replicated at every flown/priced
  // site (facingRaster + refusal, vcarveFlatRaster,
  // offset stats, facingRasterEnds), so exact emission
  // alone diverges the estimator from the flown raster
  // in the near-line gate window (measured -3.458 s),
  // and the dedupe absorbs sub-micron edge multiplicity
  // (comb 100 exact vs 11). General-coordinate price
  // delta is exactly 0; the bounds-window candidate
  // overcount is the facinglinecount runs-check
  // residual, not precision.
  const edgeYs = new Set<number>();
  for (const s of profileSegs) {
    if (s.kind !== "line" || !s.p1 || !s.p2) continue;
    if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
  }
  const edgeYsMm = [...edgeYs].sort((a, b) => a - b);

  // Facing contour factors (V4.24 facing contour-shrink): the
  // (sharp, arcs) pair estFacing prices the generator's
  // offsetLoop contour with, from the profile segs — the same
  // collection edge_ys_mm comes from. `contour_sharp` is always
  // emitted (even 0 — it signals the fields exist); the arcs
  // only when non-empty. `contour_round` (V4.14 facing corner
  // wedge) is the round-join sum over convex line-line
  // junctions — always emitted like `contour_sharp`, for the
  // same reason. `contour_round_joins` (V4.14 follow-up (a)) is
  // the per-junction form of the round sum — [θ, dMax] per
  // convex line-line junction, dMax the largest tool radius at
  // which the generator emits the join there — emitted only when
  // non-empty, like `contour_arcs`. An arc entry may carry a
  // third element, the swing dMax (v426swingprice), and a
  // fourth, the swing dMin (v426swingnontangent): the tool-
  // radius interval [dMin, dMax] on which the generator emits
  // the vanished-arc swing there (emission geometry + gouge
  // guard, contourFactors' swingInterval), present only when
  // it differs from the free interval (r, 2r] — a free arc
  // stays a pair, a never-emitting arc reads dMax = r. Rounded
  // like the other est fields (sharp to 3 dp, round to 3 dp,
  // sweep to 3 dp, radius to 3 dp, dMax/dMin to 3 dp — the
  // estimator's contour length is exact to <1e-3 mm at that
  // rounding). Both the profile est
  // and the facing est carry them (the B16 area_mm2 pattern:
  // the facing fix-up copies the profile est for an appended
  // facing layer).
  const contour = contourFactors(profileSegs);
  const contourSharp = pyRound(contour.sharp, 3);
  const contourRound = pyRound(contour.round, 3);
  const contourArcs: ([number, number] | [number, number, number] | [number, number, number, number])[] =
    contour.arcs.map((arc) =>
      arc.length === 4
        ? [pyRound(arc[0], 3), pyRound(arc[1], 3), pyRound(arc[2], 3), pyRound(arc[3], 3)]
        : arc.length === 3
          ? [pyRound(arc[0], 3), pyRound(arc[1], 3), pyRound(arc[2], 3)]
          : [pyRound(arc[0], 3), pyRound(arc[1], 3)],
    );
  const contourRoundJoins: [number, number][] = contour.roundJoins.map(([t, d]) => [
    pyRound(t, 3),
    pyRound(d, 3),
  ]);
  // Arc clusters (v426miterkinkprice): the exact miter-chain
  // records, rounded like the arcs (theta/radius/delta 3 dp;
  // arc_indices are positions, carried verbatim). Emitted
  // only when non-empty — a tangent outline carries none.
  const contourArcClusters = contour.arcClusters.map((c) => ({
    arcs: c.arcs.map(([t, r]) => [pyRound(t, 3), pyRound(r, 3)] as [number, number]),
    deltas: c.deltas.map((d) => pyRound(d, 3)),
    arc_indices: c.arc_indices,
    ...(c.closed ? { closed: true } : {}),
  }));
  // Far-join outward clearances (v426farjoinland):
  // [theta, dMaxOut] per gouge-refusable convex line-line
  // junction; dMaxOut rounds DOWN so the rounded
  // descriptor never admits past the measured clearance
  // by more than the guard slack already in it.
  const contourRoundJoinsOut: [number, number][] = contour.roundJoinsOut.map(
    ([t, d]) => [pyRound(t, 3), Math.floor(d * 1000) / 1000],
  );
  // Kink joins (v426kinkstub): [delta, dMin, dMax] per convex
  // kink junction next to a surviving arc where the generator
  // flies the round-join detour inside the window. The window
  // edges round INWARD (dMin up, dMax down) so the rounded
  // descriptor never charges the stub term outside the
  // measured window; delta rounds like the other angles.
  const contourKinkJoins: [number, number, number][] = contour.kinkJoins.map(
    ([delta, dMin, dMax]) => [
      pyRound(delta, 3),
      Math.ceil(dMin * 1000) / 1000,
      Math.floor(dMax * 1000) / 1000,
    ],
  );
  // Outer-notch trim records (v426trimrecord): [width, depth]
  // per rectangular notch, rounded like the other est fields.
  const contourOuterNotches: [number, number, number, number, number, number, number][] =
    contour.outerNotches.map(([w, h, landPrev, landNext, riserPrev, riserNext]) => [
      pyRound(w, 3),
      pyRound(h, 3),
      landPrev < 0 ? -1 : pyRound(landPrev, 3),
      landNext < 0 ? -1 : pyRound(landNext, 3),
      0,
      riserPrev < 0 ? -1 : pyRound(riserPrev, 3),
      riserNext < 0 ? -1 : pyRound(riserNext, 3),
    ]);
  // Outer V-notch trim records (v426trimvnotch symmetric
  // with lands v426twonotchinteract, v426unequalvtrim
  // unequal): [width, depth, landPrev, landNext] per
  // symmetric V-notch, [width, depth, minArm] per unequal
  // one, [width, depth] legacy, rounded like the other
  // est fields.
  const contourOuterVNotches: ([number, number] | [number, number, number] | [number, number, number, number, number, number])[] =
    contour.outerVNotches.map((r) =>
      r.length === 6
        ? [
            pyRound(r[0], 3),
            pyRound(r[1], 3),
            r[2] < 0 ? -1 : pyRound(r[2], 3),
            r[3] < 0 ? -1 : pyRound(r[3], 3),
            r[4] < 0 ? -1 : pyRound(r[4], 3),
            r[5] < 0 ? -1 : pyRound(r[5], 3),
          ]
        : r.length === 3
            ? [pyRound(r[0], 3), pyRound(r[1], 3), pyRound(r[2], 3)]
            : [pyRound(r[0], 3), pyRound(r[1], 3)],
    );
  // Outer-channel trim records (v426nonrecttrimrecord):
  // [mouth, length, factor, clearance] per non-rectangular
  // excursion; clearance rounds UP so the rounded record
  // never gates the bridged price below the measured
  // clearance.
  const contourOuterChannels: [number, number, number, number][] =
    contour.outerChannels.map(([w, len, fexc, clr]) => [
      pyRound(w, 3),
      pyRound(len, 3),
      pyRound(fexc, 3),
      Math.ceil(clr * 1000) / 1000,
    ]);
  // Lobe-window records (v426lobewindowprice):
  // [mouth, lobeDeath, clearance, interior pts]; death
  // rounds DOWN and clearance UP so the rounded record
  // never prices the envelope outside the measured window.
  const contourOuterLobeWindows: number[][] = contour.outerLobeWindows.map(
    (rec) => [
      pyRound(rec[0]!, 3),
      Math.floor(rec[1]! * 1000) / 1000,
      Math.ceil(rec[2]! * 1000) / 1000,
      ...rec.slice(3).map((v) => pyRound(v, 3)),
    ],
  );
  // Short mixed-segment records (v426shortsegmentrecord):
  // length per concave/convex segment, rounded like the
  // other est fields.
  const contourShortSegments: number[] = contour.shortSegments.map((r) =>
    pyRound(r, 3),
  );
  // Bite neighbour records (v426arcbitemouth): rounded like
  // the other est fields (angles/lengths to 3 dp).
  const contourArcBites: [number, number, number, number, number, number, number][] =
    contour.arcBites.map((rec) => rec.map((v) => pyRound(v, 3)) as typeof rec);
  // Lobe-band records (v426elbowlobeband): head fields
  // rounded like the other est fields, clearance floored
  // (the gate never reaches into the bridged regime),
  // knot radii rounded (first ceiled past the pinch band),
  // knot lobe perimeters ceiled (never under the lobe).
  const contourOuterLobes: number[][] = contour.outerLobes.map((rec) =>
    rec.map((v, idx) =>
      idx === 3
        ? Math.floor(v * 1000) / 1000
        : idx === 4 || (idx >= 5 && idx % 2 === 1)
          ? Math.ceil(v * 1000) / 1000
          : pyRound(v, 3),
    ),
  );
  // Stair-tread / land-riser composition records
  // (v426stairtreadcompose): rounded like the other est
  // fields; the cap flag stays 0/1.
  const contourStairTreads: number[][] = contour.stairTreads.map(
    ([convexFirst, ...lens]) => [
      convexFirst!,
      ...lens.map((l) => pyRound(l, 3)),
    ],
  );
  const contourLandRisers: [number, number, number, number][] =
    contour.landRisers.map(([g, r, w, h]) => [
      pyRound(g, 3),
      pyRound(r, 3),
      pyRound(w, 3),
      pyRound(h, 3),
    ]);
  // Outer bottom-notch trim records (v426shallowbottomtrim):
  // [mouth, x1, h1, x2, h2] per quad excursion, rounded
  // like the other est fields.
  const contourOuterBottomNotches: [number, number, number, number, number][] =
    contour.outerBottomNotches.map(([w, x1, h1, x2, h2]) => [
      pyRound(w, 3),
      pyRound(x1, 3),
      pyRound(h1, 3),
      pyRound(x2, 3),
      pyRound(h2, 3),
    ]);
  // Outward kink joins (v426kinkfinish): same inward
  // rounding, so the rounded descriptor never subtracts the
  // excess outside the measured window.
  // Facing inward vanish (v426islandchannelrecord): the
  // profile outline's proven-null inward offset when a
  // channel/tab neck pinches the facing contour before
  // the bbox min-side vanish. Profile+facing carry it
  // (the contour-fields pattern); fixFacingLayers copies
  // it to an appended facing.
  const contourInwardMax = facingContourInwardMaxMm(profileSegs, profilePoly);
  // Bite-chain records (v426twobiteshared): rounded like
  // the other est fields (angles/lengths to 3 dp; the kind
  // tags are integers and round to themselves).
  const contourArcBiteChains: number[][] = contour.arcBiteChains.map((rec) =>
    rec.map((v) => pyRound(v, 3)),
  );
  // Hook neighbour records (v426hookneighbourwall): full
  // precision, NOT rounded like the other est fields. The
  // consumer reconstructs a local loop from the record and
  // offsets it; the bridge form (join arc + diagonal vs
  // miter) is decided by a discriminant that is exactly
  // zero for the socket form (turnA = turnB = phi/2,
  // collinear neighbours — the offset neighbour line is
  // tangent to the join circle), so 3 dp rounding flips
  // the topology either way (socket225 resid -1.053,
  // socket350 +1.678 at d = 5; 6 dp still flips
  // socket225/270). The record is the geometry, not a
  // price field — it rides unrounded.
  const contourArcHooks: [number, number, number, number, number, number, number, number][] =
    contour.arcHooks.map((rec) => [...rec] as typeof rec);
  const contourKinkJoinsOut: [number, number, number][] = contour.kinkJoinsOut.map(
    ([delta, dMin, dMax]) => [
      pyRound(delta, 3),
      Math.ceil(dMin * 1000) / 1000,
      Math.floor(dMax * 1000) / 1000,
    ],
  );
  // Arc-both bite records (v426arcneighbourbite):
  // [r, thetaPrev, Rprev, thetaNext, Rnext], rounded like
  // the other est fields.
  const contourArcBiteBoth: [number, number, number, number, number][] =
    contour.arcBiteBoth.map(([r, thP, rP, thN, rN]) => [
      pyRound(r, 3),
      pyRound(thP, 3),
      pyRound(rP, 3),
      pyRound(thN, 3),
      pyRound(rN, 3),
    ]);
  // Mouth-closed records (v426mouthclosedbite): [theta, r,
  // wall] per canonical socket/keyhole mouth, rounded like
  // the other est fields.
  const contourArcMouths: [number, number, number][] = contour.arcMouths.map(
    ([theta, r, w]) => [pyRound(theta, 3), pyRound(r, 3), pyRound(w, 3)],
  );

  // Profile last. (Python's _pest carries the full estimate:
  // area / min width / bbox from the profile polygon — B16
  // added area_mm2 to it alongside the facing layer, and the
  // facing fix-up copies it for an appended facing layer, so
  // the profile est carries them too, not just perimeter.)
  // Exact perimeter/area/min_width (V4.26
  // facingminwidth3dp): the facing tool-fit gate reads
  // min_width first (fits: dia <= mw - clearance), and at
  // 3 dp a just-too-narrow width rounds up to the
  // threshold and admits the tool (mw 6.8496 -> 6.85
  // admits EM6.35, est 13.354 s vs 42.272 s at the exact
  // largest fitting tool); the vanish gate flips the
  // same way. The profile record is the fixFacingLayers
  // source for an appended facing (the exact-bbox
  // pattern), so profile + facing carry exact values;
  // pocket/through-cut/island descriptors are exact
  // too (V4.26 descriptor3dp).
  const profEst: LayerEstimate = {
    perimeter_mm: segsPerimeter(profileSegs),
    depth_mm: pyRound(thickness, 3),
  };
  if (profilePoly.length) {
    const pxs = profilePoly.map((p) => p.x);
    const pys = profilePoly.map((p) => p.y);
    profEst.area_mm2 = Math.abs(polyArea(profilePoly));
    profEst.min_width_mm = Math.min(
      Math.max(...pxs) - Math.min(...pxs),
      Math.max(...pys) - Math.min(...pys),
    );
    // Exact bbox (V4.26 facinganchor3dp): the facing
    // estimator's anchor-only line count / chord exit price
    // from this box (fixFacingLayers copies it), and at
    // 3 dp the grid phase flips the line count on general
    // coordinates. Pocket/island/child/ring bboxes are
    // exact too (V4.26 descriptorbbox3dp).
    profEst.bbox_mm = [
      Math.min(...pxs),
      Math.min(...pys),
      Math.max(...pxs),
      Math.max(...pys),
    ];
  }
  if (edgeYsMm.length) profEst.edge_ys_mm = edgeYsMm;
  profEst.contour_sharp = contourSharp;
  profEst.contour_round = contourRound;
  if (contourArcs.length) profEst.contour_arcs = contourArcs;
  if (contourRoundJoins.length) profEst.contour_round_joins = contourRoundJoins;
  if (contourRoundJoinsOut.length) profEst.contour_round_joins_out = contourRoundJoinsOut;
  if (contourKinkJoins.length) profEst.contour_kink_joins = contourKinkJoins;
  if (contourOuterNotches.length) profEst.contour_outer_notches = contourOuterNotches;
  if (contourOuterVNotches.length) profEst.contour_outer_v_notches = contourOuterVNotches;
  if (contourOuterChannels.length) profEst.contour_outer_channels = contourOuterChannels;
  if (contourShortSegments.length) profEst.contour_short_segments = contourShortSegments;
  if (contourOuterLobes.length) profEst.contour_outer_lobes = contourOuterLobes;
  if (contourStairTreads.length) profEst.contour_stair_treads = contourStairTreads;
  if (contourLandRisers.length) profEst.contour_land_risers = contourLandRisers;
  if (contourOuterBottomNotches.length) profEst.contour_outer_bottom_notches = contourOuterBottomNotches;
  if (contourOuterLobeWindows.length) profEst.contour_outer_lobe_windows = contourOuterLobeWindows;
  if (contourKinkJoinsOut.length) profEst.contour_kink_joins_out = contourKinkJoinsOut;
  if (contourArcBites.length) profEst.contour_arc_bites = contourArcBites;
  if (contourInwardMax !== undefined) profEst.contour_inward_max_mm = contourInwardMax;
  if (contourArcBiteChains.length) profEst.contour_arc_bite_chains = contourArcBiteChains;
  if (contourArcBiteBoth.length) profEst.contour_arc_bite_both = contourArcBiteBoth;
  if (contourArcHooks.length) profEst.contour_arc_hooks = contourArcHooks;
  if (contourArcMouths.length) profEst.contour_arc_mouths = contourArcMouths;
  if (contourArcClusters.length) profEst.contour_arc_clusters = contourArcClusters;
  // V4.24 E3 entry/exit redesign: the profile's entry anchor —
  // the design loop's farthest point + outward unit (the
  // generator's contour starts there, and the lead-in ramp
  // leaves along the outward). E3 reads the pair to price the
  // entry's entry/exit. Absent when the anchor cannot be
  // determined (E3 falls back to the centroid).
  const profAnchor = profileFarthestMm(profileSegs, profilePoly);
  if (profAnchor !== null) {
    profEst.start_mm = profAnchor.start_mm;
    profEst.outward_mm = profAnchor.outward_mm;
    // v426outlinemultiloopcap: the per-contour anchor list —
    // one record per outline loop so a merged multi-loop
    // profile prices each contour's lead-in cap from its own
    // anchor (merge concatenates; a side without it drops
    // the field and the full ramp stands). The facing est
    // below does not carry it.
    profEst.profile_anchors = [
      [
        profAnchor.start_mm[0],
        profAnchor.start_mm[1],
        profAnchor.outward_mm[0],
        profAnchor.outward_mm[1],
      ],
    ];
  }
  // V4.26 exitanchor: the facing entry anchor on the profile
  // est (the B16 edge_ys pattern) — a facing appended later
  // by fixFacingLayers copies it instead of pricing from the
  // centroid. The facing contour starts at the design loop's
  // start shifted by -toolR*v (the miter point).
  {
    const [fs, fu] = loopStartOutwardMm(profileSegs, profilePoly, true);
    if (fs !== null && fu !== null) {
      profEst.facing_start_mm = fs;
      profEst.facing_outward_mm = fu;
      const fv = loopOffsetDirMm(profileSegs, profilePoly, true);
      if (fv !== null) profEst.facing_offset_mm = fv;
    }
  }
  // V4.26 facingexitchord: the facing outline seg tuples on
  // the profile est (the B16 edge_ys pattern) — E3 replicates
  // facingRaster over them to price the facing exit at the
  // flown last run end; fixFacingLayers copies them to an
  // appended facing. Poly (spline) chains expand to chord
  // tuples (facingpolyoutline). The facing est below
  // carries the same list.
  const facingOutlines = facingOutlinesMm(profileSegs, profilePoly);
  if (facingOutlines !== null) profEst.facing_outlines_mm = facingOutlines;
  // v426outlinethread: the outer outline itself, one loop of
  // records — the planner builds neighbour keep-outs from
  // every part's outline_segs and prices the capped lead-in
  // capLeadIn flies (estProfile + entryExit together). The
  // facing est below does not carry it.
  if (profileSegs.length) profEst.outline_segs = [outlineSegRecords(profileSegs)];
  // First-segment records (v426tabbedfirstseg climb +
  // v426grainfirstseg reversed + long axis): the outer
  // contour's placed-0 diagonal segment forms
  // (firstSegGeomSegs feeds both). The facing est does not
  // carry them (fixFacingLayers copies fields explicitly;
  // a facing layer prices no tabbed bottom diagonal).
  {
    const geom = firstSegGeomSegs(profileSegs, profilePoly);
    const rec = geom
      ? profileFirstSegRecord({ layer: "", segs: geom, closed: true }, true)
      : null;
    if (rec !== null) profEst.first_seg_mm = rec;
    const rev = geom
      ? profileFirstSegRevRecord({ layer: "", segs: geom, closed: true }, true)
      : null;
    if (rev !== null) profEst.first_seg_rev_mm = rev;
  }
  // Piecewise first-segment records + long axis
  // (v426firstsegpiecewise): the outer contour's
  // placed-0 diagonal form per regime, climb (reversed
  // offset + farthest rotation) and flipped (unreversed
  // + farthest rotation). The facing est does not carry
  // them (fixFacingLayers copies fields explicitly; a
  // facing layer prices no tabbed bottom diagonal).
  {
    const geom = firstSegGeomSegs(profileSegs, profilePoly);
    if (geom) {
      const loop = { layer: "", segs: geom, closed: true };
      const pw = profileFirstSegPwRecord(loop, true, false);
      if (pw !== null) profEst.first_seg_pw_mm = pw;
      const revPw = profileFirstSegPwRecord(loop, true, true);
      if (revPw !== null) profEst.first_seg_rev_pw_mm = revPw;
    }
    if (profilePoly.length) {
      const pxs = profilePoly.map((q) => q.x);
      const pys = profilePoly.map((q) => q.y);
      const dx = Math.max(...pxs) - Math.min(...pxs);
      const dy = Math.max(...pys) - Math.min(...pys);
      if (Math.abs(dx - dy) >= 0.05) profEst.loop_long_axis = dx >= dy ? "x" : "y";
    }
  }
  addLayer("PROFILE_THRU", "profile", 0.0, thickness, profileSegs, { est: profEst });

  // ---- facing (B16): stock thicker than the part gets a facing
  // operation. Parts are bottom-aligned (the bottom of the
  // material is the bottom of the part), so when the stock is
  // thicker than the part the excess sits ON TOP and must be
  // faced off before any other cut of that part — the facing
  // layer is a pocket over the part's outer outline, from the
  // stock top down to the part top (floor_z is the part top).
  // The stock thickness is the given material's thickness, else
  // the suggested thickness (tallest part rounded up to the
  // next 1 mm); it is computed here, before planning, so the
  // facing layer is in the layer list the planner sees. The
  // suggested material is reused below (fit check + manifest)
  // instead of recomputed. In a merged job the per-part
  // suggested thickness can be smaller than the merged stock —
  // plan() / runMultiPart fixes the facing excess up after the merge.
  // (step_to_vcarve.py:1864-1894.)
  if (suggestedMaterial === null && !material) {
    suggestedMaterial = suggestMaterial(bb.xmax - bb.xmin, bb.ymax - bb.ymin, thickness, 0.0);
  }
  const stockThickness = material ? material.thickness : suggestedMaterial!.thickness;
  const facingExcess = stockThickness - thickness;
  if (facingExcess > 0.01 && profileSegs.length && profilePoly.length) {
    // No outline (no planar Z face — an --auto orientation)
    // means no facing layer: addLayer would no-op on the
    // empty segs anyway, and the bbox math needs the poly.
    const fpx = profilePoly.map((p) => p.x);
    const fpy = profilePoly.map((p) => p.y);
    addLayer("FACING", "facing", 0.0, facingExcess, profileSegs, {
      floor_z: pyRound(thickness, 3),
      depth_total: pyRound(facingExcess, 3),
      est: {
        // Exact area/min_width/perimeter, like the profile
        // est's (V4.26 facingminwidth3dp).
        area_mm2: Math.abs(polyArea(profilePoly)),
        min_width_mm: Math.min(
          Math.max(...fpx) - Math.min(...fpx),
          Math.max(...fpy) - Math.min(...fpy),
        ),
        depth_mm: pyRound(facingExcess, 3),
        perimeter_mm: segsPerimeter(profileSegs),
        // Exact bbox, like the profile est's
        // (V4.26 facinganchor3dp).
        bbox_mm: [
          Math.min(...fpx),
          Math.min(...fpy),
          Math.max(...fpx),
          Math.max(...fpy),
        ],
        loop_count: 1,
        ...(edgeYsMm.length ? { edge_ys_mm: edgeYsMm } : {}),
        contour_sharp: contourSharp,
        contour_round: contourRound,
        ...(contourArcs.length ? { contour_arcs: contourArcs } : {}),
        ...(contourRoundJoins.length ? { contour_round_joins: contourRoundJoins } : {}),
        ...(contourRoundJoinsOut.length ? { contour_round_joins_out: contourRoundJoinsOut } : {}),
        ...(contourKinkJoins.length ? { contour_kink_joins: contourKinkJoins } : {}),
        ...(contourOuterNotches.length ? { contour_outer_notches: contourOuterNotches.map((r) => [...r] as [number, number, number, number, number, number, number]) } : {}),
        ...(contourOuterVNotches.length ? { contour_outer_v_notches: contourOuterVNotches } : {}),
        ...(contourOuterChannels.length ? { contour_outer_channels: contourOuterChannels } : {}),
        ...(contourShortSegments.length ? { contour_short_segments: contourShortSegments } : {}),
        ...(contourOuterLobes.length ? { contour_outer_lobes: contourOuterLobes } : {}),
        ...(contourStairTreads.length ? { contour_stair_treads: contourStairTreads } : {}),
        ...(contourLandRisers.length ? { contour_land_risers: contourLandRisers } : {}),
        ...(contourOuterBottomNotches.length ? { contour_outer_bottom_notches: contourOuterBottomNotches } : {}),
        ...(contourOuterLobeWindows.length ? { contour_outer_lobe_windows: contourOuterLobeWindows.map((r) => [...r]) } : {}),
        ...(contourKinkJoinsOut.length ? { contour_kink_joins_out: contourKinkJoinsOut } : {}),
        ...(contourArcBites.length ? { contour_arc_bites: contourArcBites } : {}),
        ...(contourInwardMax !== undefined ? { contour_inward_max_mm: contourInwardMax } : {}),
        ...(contourArcBiteChains.length ? { contour_arc_bite_chains: contourArcBiteChains } : {}),
        ...(contourArcBiteBoth.length ? { contour_arc_bite_both: contourArcBiteBoth } : {}),
        ...(contourArcHooks.length ? { contour_arc_hooks: contourArcHooks } : {}),
        ...(contourArcMouths.length ? { contour_arc_mouths: contourArcMouths } : {}),
        // V4.24 E3 entry/exit redesign + V4.26 exitanchor:
        // the facing's entry anchor — the design loop's
        // start + outward normal + offset direction v (the
        // generator's contour starts at start - toolR*v, the
        // miter point). E3 reads them for the entry and the
        // last raster line end for the exit. Absent when the
        // normal cannot be determined (E3 falls back to the
        // centroid).
        ...(contourArcClusters.length ? { contour_arc_clusters: contourArcClusters } : {}),
        ...(() => {
          const [s, u] = loopStartOutwardMm(profileSegs, profilePoly, true);
          if (s === null || u === null) return {};
          const v = loopOffsetDirMm(profileSegs, profilePoly, true);
          return v === null
            ? { start_mm: s, outward_mm: u }
            : { start_mm: s, outward_mm: u, offset_mm: v };
        })(),
        // V4.26 facingexitchord: the outline seg tuples E3
        // replicates facingRaster over for the exit anchor
        // (same list as the profile est's; copied, not
        // aliased — the layout translation rewrites tuples).
        ...(facingOutlines !== null
          ? { facing_outlines_mm: facingOutlines.map((o) => o.map((s) => [...s] as typeof s)) }
          : {}),
      },
    });
  }

  // V4.15: finish layers for the sculpted faces the
  // post-processing loop decided are finishable from above. A
  // finish layer has no DXF loops (addLayer no-ops on empty
  // segs), so it is pushed directly: segment_count 0, no
  // floor_z (the floor IS the surface). start_depth is the
  // depth of the surface's peak below the part top (0 when the
  // surface crowns the part, as the dome does) and cut_depth
  // the surface's z-span — so the entry's Z band (validator's
  // model: z_top = part top − start_depth, z_bottom = z_top −
  // cut_depth) is the surface's exact Z range. When
  // start_depth > 0 the layer name carries the _START suffix
  // the validator parses the start from (the pocket/drill
  // convention).
  for (let fi = 0; fi < finishFaces.length; fi++) {
    const rec = finishFaces[fi]!;
    const start = pyRound(zmax - rec.surfaceZMax, 3);
    layers.push({
      layer: `FINISH_SCULPTED_${fi + 1}` + (start > 0 ? `_START${pyFormatFixed(start, 2)}` : ""),
      operation: "finish",
      start_depth: start,
      cut_depth: pyRound(rec.zSpan, 3),
      segment_count: 0,
      est: {
        // Exact area/bbox (V4.26 finishsculptedexact), like
        // the pocket/profile descriptors: the bbox is the
        // surface record's own box (copied, not aliased —
        // layout rewrites both), and layout's 3 dp copy of
        // it admitted a patch narrower than the ball-nose
        // fit gate. Depth/Z stays 3 dp (layerzexact).
        area_mm2: rec.area,
        depth_mm: pyRound(rec.zSpan, 3),
        bbox_mm: [...rec.surface.bbox],
        loop_count: 1,
      },
      surface: rec.surface,
    });
    if (rec.boundaryNote !== undefined) {
      flags.push(
        `FINISH BOUNDARY RASTER: FINISH_SCULPTED_${fi + 1} ${rec.boundaryNote}`,
      );
    }
    if (rec.scallopNote !== undefined) {
      flags.push(
        `FINISH CONSTANT SCALLOP: FINISH_SCULPTED_${fi + 1} ${rec.scallopNote}`,
      );
    }
  }

  // Small-feature flags.
  if (minTool > 0) {
    for (const h of holes) {
      if (h.dia < minTool) {
        flags.push(`HOLE SMALLER THAN MIN TOOL ${minTool}mm: dia ${fmt(h.dia)}`);
      }
    }
    for (const p of pockets) {
      const pbb = p.face.bbox;
      if (Math.min(pbb.xmax - pbb.xmin, pbb.ymax - pbb.ymin) < minTool) {
        flags.push(`POCKET NARROWER THAN MIN TOOL: floor Z ${fmt(p.z)}`);
      }
    }
  }

  // ---- flexible modes: --only
  let finalLayers = layers;
  let finalDxfLayers = dxfLayers;
  if (opts.only) {
    const wanted = new Set(opts.only.split(",").map((s) => s.trim()).filter(Boolean));
    finalLayers = layers.filter((L) => wanted.has(L.operation));
    finalDxfLayers = new Map(
      [...dxfLayers.entries()].filter(([k]) => finalLayers.some((L) => L.layer === k)),
    );
  }


  // ---- dogbone/T-bone inside-corner census
  // (v428dogbonerelief): opt-in only — absent/false leaves
  // every layer/flag byte-identical. Sharp inside corners
  // on pocket/profile contours are measured from the
  // classified loops (corner, wall directions, void
  // angle, depth, neighbour clearance + clipped neighbour
  // geometry for the planner's disc test); modeled fillet
  // corners carry their radius; outside/arc-blended/
  // out-of-window corners are excluded by name. An
  // outline whose segments duplicate/merge (the rounded-
  // pocket merged-feature form) is ambiguous: named, no
  // corner guessed from it. The planner sizes relief
  // from its planned tool; nothing is cut here.
  if (opts.dogboneRelief?.fly) {
    const classSegToSeg = (sg: ClassSeg): Seg[] => {
      if (sg.kind === "line") return [{ kind: "line", p1: sg.p1, p2: sg.p2 }];
      if (sg.kind === "arc") {
        return [{
          kind: "arc", c: sg.c, r: sg.r,
          a0: (sg.a0 * Math.PI) / 180, a1: (sg.a1 * Math.PI) / 180,
          ccw: true,
        }];
      }
      if (sg.kind === "circle") {
        return [{ kind: "arc", c: sg.c, r: sg.r, a0: 0, a1: Math.PI * 2, ccw: true }];
      }
      const out: Seg[] = [];
      for (let i = 0; i + 1 < sg.pts.length; i++) {
        out.push({ kind: "line", p1: sg.pts[i]!, p2: sg.pts[i + 1]! });
      }
      return out;
    };
    // Neighbour geometry for the whole part: every
    // layer's segments as chords + every hole circle.
    const neighbourSegs: [number, number, number, number][] = [];
    for (const segs of finalDxfLayers.values()) {
      for (const sg of segs) {
        for (const g of classSegToSeg(sg)) {
          const pts = segPoints(g, 10);
          for (let i = 0; i + 1 < pts.length; i++) {
            neighbourSegs.push([
              pyRound(pts[i]!.x, 3), pyRound(pts[i]!.y, 3),
              pyRound(pts[i + 1]!.x, 3), pyRound(pts[i + 1]!.y, 3),
            ]);
          }
        }
      }
    }
    const neighbourCircles: [number, number, number][] =
      holes.map((h) => [h.cx, h.cy, h.dia / 2]);
    for (const L of finalLayers) {
      if (L.operation !== "pocket" && L.operation !== "profile") continue;
      const segs = finalDxfLayers.get(L.layer) ?? [];
      if (!segs.length) continue;
      // Duplicate/merged outline guard: the same segment
      // twice means the contour is not one clean loop set
      // (rounded-pocket merged feature) — ambiguous.
      const seenSeg = new Set<string>();
      let duplicate = false;
      for (const sg of segs) {
        const key = JSON.stringify(sg, (_k, v) =>
          typeof v === "number" ? pyRound(v, 3) : v);
        const rev = sg.kind === "line"
          ? JSON.stringify({ kind: "line", p1: sg.p2, p2: sg.p1 }, (_k, v) =>
              typeof v === "number" ? pyRound(v, 3) : v)
          : key;
        if (seenSeg.has(key) || seenSeg.has(rev)) duplicate = true;
        seenSeg.add(key);
      }
      if (duplicate) {
        L.est = {
          ...L.est,
          dogbone: {
            corners: [],
            excluded: [{
              corner_mm: [0, 0],
              reason: "outline_ambiguous",
              detail: `layer ${L.layer} outline segments duplicate/merge — inside corners cannot be measured from it; NOT RELIEVED, named not guessed (remodel the corner sharp or fillet it in CAD)`,
            }],
          },
        };
        flags.push(
          `dogbone_ambiguous: layer ${L.layer} outline segments duplicate/merge — inside corners not measured, NOT RELIEVED (named, not guessed)`,
        );
        continue;
      }
      const loops = assemble(segs.flatMap(classSegToSeg));
      const closedLoops = loops.filter((l) => l.closed);
      if (!closedLoops.length) continue;
      const loopPts = closedLoops.map((l) => loopPoints(l));
      const baseVoid = L.operation === "pocket" || /THROUGH_CUT/.test(L.layer);
      const interiorVoid = closedLoops.map((l, li) => {
        const depth = closedLoops.reduce(
          (n, _o, oi) => n + (oi !== li &&
            pointInPolygon(loopPts[li]![0]!.x, loopPts[li]![0]!.y, loopPts[oi]!)
            ? 1 : 0), 0);
        return depth % 2 === 0 ? baseVoid : !baseVoid;
      });
      const census = measureDogboneCorners(
        closedLoops, interiorVoid, L.cut_depth,
        neighbourSegs, neighbourCircles,
      );
      // A modeled pocket floor fillet owns the corner
      // floor: relief plunging to the floor would cut
      // the fillet away — excluded by name.
      const floorRc = L.est.floor_fillet_radius_mm;
      if (typeof floorRc === "number" && floorRc > 0 && census.corners.length) {
        for (const c of census.corners) {
          census.excluded.push({
            corner_mm: c.corner_mm,
            reason: "floor_fillet",
            detail: `inside corner at (${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) sits on a modeled pocket floor fillet R${fmt(floorRc)} — NOT RELIEVED (the relief plunge would cut the fillet); square it by hand or remodel the floor sharp`,
          });
        }
        census.corners = [];
      }
      const r3 = (v: number) => pyRound(v, 3) + 0;
      const r6 = (v: number) => pyRound(v, 6) + 0;
      L.est = {
        ...L.est,
        dogbone: {
          corners: census.corners.map((c) => ({
            corner_mm: [r3(c.corner_mm[0]), r3(c.corner_mm[1])] as [number, number],
            wall_dirs_mm: [
              [r6(c.wall_dirs_mm[0][0]), r6(c.wall_dirs_mm[0][1])],
              [r6(c.wall_dirs_mm[1][0]), r6(c.wall_dirs_mm[1][1])],
            ] as [[number, number], [number, number]],
            angle_deg: r3(c.angle_deg),
            depth_mm: r3(c.depth_mm),
            clearance_mm: r3(c.clearance_mm),
            loop_perimeter_mm: r3(c.loop_perimeter_mm),
            s_mm: r3(c.s_mm),
            ...(c.fillet_radius_mm !== undefined
              ? { fillet_radius_mm: r3(c.fillet_radius_mm) } : {}),
            ...(c.neighbours_mm ? { neighbours_mm: c.neighbours_mm } : {}),
            ...(c.neighbour_circles_mm
              ? { neighbour_circles_mm: c.neighbour_circles_mm } : {}),
          })),
          excluded: census.excluded.map((e) => ({
            ...e,
            corner_mm: [r3(e.corner_mm[0]), r3(e.corner_mm[1])] as [number, number],
          })),
        },
      };
      if (census.corners.length) {
        flags.push(
          `dogbone_detected: layer ${L.layer} ${census.corners.length} inside corner(s) measured ` +
            census.corners.map((c) =>
              `(${fmt(c.corner_mm[0])},${fmt(c.corner_mm[1])}) ${pyFormatFixed(c.angle_deg, 0)}deg depth ${fmt(c.depth_mm)} clearance ${fmt(c.clearance_mm)}` +
              (c.fillet_radius_mm !== undefined ? ` modeled fillet R${fmt(c.fillet_radius_mm)}` : ""),
            ).join("; ") +
            ` — relief flies only as planned with the clearing/profile tool (config dogbone_relief)`,
        );
      }
      for (const e of census.excluded) {
        flags.push(`dogbone_excluded: layer ${L.layer} ${e.detail}`);
      }
    }
  }

  // Time-estimate inputs for tool planning (attached even with
  // --no-toolplan: multi_part.py plans the merged job from these).
  for (const L of finalLayers) {
    if (L.operation === "drill") {
      const n = (L.centres?.length ?? 0) || 1;
      L.est = { hole_count: n, hole_dia_mm: L.diameter ?? 0, depth_mm: L.cut_depth };
    }
  }

  // No plan (multi_part plans the merged job, or --no-toolplan):
  // still order the layers so dependencies are respected and
  // the profile is last — the manifest is cut in list order.
  // (The toolplan branch is V4.6's; this stage always runs
  // the no-plan ordering.) Capture the emission order first:
  // the single-part path plans on it (see classifySolid's
  // doc comment) — the no-plan ordering re-sorts by layer
  // name as the tool key, which the plan's index tie-break
  // would then preserve.
  const emissionLayers = [...finalLayers];
  const [orderedLayers, depWarn] = orderEntries(
    finalLayers,
    (e) => (e as { tool_id?: string }).tool_id ?? e.layer,
  );
  for (const w of depWarn) flags.push(`CUT ORDER: ${w}`);
  finalLayers = orderedLayers;

  // ---- material fit-or-error (BRA-16): after classification,
  // before anything is written. A part that cannot be cut from
  // the given material fails here, named, with no outputs.
  // (suggestedMaterial was computed above, in the facing block,
  // and is reused here instead of recomputed.) Skipped when
  // the caller deferred the fit decision (B8: the stages
  // multi-part pre-pass — orient() decides per part in the
  // searched orientation, and the as-is height would condemn
  // parts the search lays flat).
  if (material && !opts.deferMaterialFit) {
    const reason = pruneReason(bb, material);
    if (reason !== null) {
      // The caller maps this to the fit_error / exit 1 path.
      // A fit failure writes no job/report, so the second-side
      // census is named in the error itself — bottom work is
      // not swallowed by a one-sided planning failure
      // (v428bottomcensus hostile case).
      const censusNote = bottomFeatures.length
        ? `; second-side work present (bottom census): ${bottomFeatures.filter((f) => f.type === "pocket").length} pocket(s), ${bottomFeatures.filter((f) => f.type === "drill").length} drill(s) — named here because no job/report is written on a fit failure`
        : "";
      throw new Error(
        `ERROR: part does not fit material ${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm: ${reason}${censusNote}`,
      );
    }
  }

  const stem = basename(stepPath).replace(/\.step$/i, "");
  const manifest: PartManifest = {
    source_step: stepPath,
    units: "mm",
    material,
    suggested_material: suggestedMaterial,
    stock: {
      x_min: pyRound(bb.xmin, 3),
      y_min: pyRound(bb.ymin, 3),
      x_max: pyRound(bb.xmax, 3),
      y_max: pyRound(bb.ymax, 3),
      z_min: pyRound(zmin, 3),
      z_max: pyRound(zmax, 3),
      thickness: pyRound(thickness, 3),
    },
    z_top: pyRound(zmax, 3),
    cut_order: ["drill", "pocket", "profile"],
    layers: finalLayers,
    holes: holes.map((h) => ({
      // The hole dict is written RAW (no rounding): cx/cy/dia
      // are the group-key values (already exact at 2/2/3 dp)
      // and z0/z1 are the raw min/max of the cylinder-face
      // bboxes — Python writes them unrounded, including the
      // ~1e-7 bbox noise (e.g. z1 14.0000001 on machined).
      cx: h.cx,
      cy: h.cy,
      dia: h.dia,
      z0: h.z0,
      z1: h.z1,
      kind: h.kind,
    })),
    pocket_count: pockets.length,
    // Second-side census, conditional (v428bottomcensus): a
    // one-sided manifest carries no bottom_features key.
    ...(bottomFeatures.length ? { bottom_features: bottomFeatures } : {}),
    post_process: postProcess.map((e) => {
      // Python's dedup only adds a "count" key when a second
      // face collapses into the entry (count >= 2); a single
      // face leaves the key absent.
      const { count, ...rest } = e;
      return count !== undefined && count > 1 ? { ...rest, count } : rest;
    }),
    flags,
  };

  // ---- write DXF (full/dxf modes only — in check/manifest
  // modes Python skips the DXF block, so no SPLINE flags are
  // appended either). SPLINE flags append here, in dxf_layers
  // insertion order, so they land after the CUT ORDER flags.
  // The manifest above holds the `flags` array by reference,
  // so these appends are visible in it; the report is built
  // below, after them.
  let dxfText: string | null = null;
  if (opts.mode === "full" || opts.mode === "dxf") {
    const { ents: dxfEnts, layerNames: dxfLayerNames } = segmentsToDxfEntities(
      finalDxfLayers,
      (name) => flags.push(`SPLINE / NON-ARC EDGE discretised to polyline on layer ${name}`),
    );
    dxfText = writeDxf(dxfEnts, dxfLayerNames);
  }

  const manifestTxt =
    `# dxf: ${stem}.dxf\n` +
    finalLayers.map((L) => `${L.layer}|${L.operation}|${pyFormatFixed(L.start_depth, 3)}|${pyFormatFixed(L.cut_depth, 3)}`).join("\n") +
    "\n";

  // ---- report.md (exact Python layout: elements joined with
  // "\n", trailing "\n"; elements carrying their own "\n"
  // produce the blank lines).
  const report: string[] = [];
  report.push(`# ${stem} — VCarve report\n`);
  report.push(
    `Stock: ${fmt(bb.xmax - bb.xmin)} x ${fmt(bb.ymax - bb.ymin)} x ${fmt(thickness)} mm, Z ${fmt(zmin)}..${fmt(zmax)}\n`,
  );
  if (material) {
    report.push(
      `Material: ${pyFormatFixed(material.x, 1)} x ${pyFormatFixed(material.y, 1)} x ${pyFormatFixed(material.thickness, 1)} mm — part fits.\n`,
    );
  } else if (suggestedMaterial) {
    report.push(
      `Material: none given — suggested ${pyFormatFixed(suggestedMaterial.x, 0)} x ${pyFormatFixed(suggestedMaterial.y, 0)} x ${pyFormatFixed(suggestedMaterial.thickness, 0)} mm (footprint rounded up to 10 mm).\n`,
    );
    // B14: an absurd suggestion does not pass as a straight
    // suggestion — the warning names the violation and points
    // at the multi-sheet split. Null when sane, so the report
    // stays byte-identical for sane suggestions.
    const absurdWarning = suggestedMaterialWarning(suggestedMaterial, opts.bed);
    if (absurdWarning !== null) report.push(`${absurdWarning}\n`);
  }
  report.push(`Layers (${finalLayers.length}):\n`);
  for (const L of finalLayers) {
    report.push(`- ${L.layer}: ${L.operation}, start ${fmt(L.start_depth)}, cut ${fmt(L.cut_depth)}, ${L.segment_count} segments`);
  }
  report.push(`\nHoles (${holes.length}):`);
  for (const h of holes) {
    report.push(`- ${h.kind} D${fmt(h.dia)} at (${fmt(h.cx)},${fmt(h.cy)}) Z ${fmt(h.z0)}..${fmt(h.z1)}`);
  }
  report.push(`\nPockets (${pockets.length}):`);
  for (const p of pockets) {
    const det = vcarveDetections.find((d) => d.pocket === p);
    const sup = det
      ? ` — v-carve detected (${det.layerName} layer, ${det.bitAngleDeg} deg V-bit)`
      : p.suppressed
        ? " — SUPPRESSED, no toolpath (non-vertical walls)"
        : "";
    report.push(`- floor Z ${fmt(p.z)}, total depth ${fmt(p.depth)}, start ${fmt(p.start)}, cut ${fmt(p.cut)}${sup}`);
  }
  // Second-side census section (v428bottomcensus): only when
  // bottom features exist, so a one-sided report is
  // byte-identical to before.
  if (bottomFeatures.length) {
    report.push(
      `\nSecond-side work (bottom census, ${bottomFeatures.length} — cut after a flip, no toolpath in this setup):`,
    );
    for (const f of bottomFeatures) {
      if (f.type === "pocket") {
        const [x1, y1, x2, y2] = f.footprint_mm;
        report.push(
          `- pocket: footprint (${fmt(x1)},${fmt(y1)})..(${fmt(x2)},${fmt(y2)}) ${fmt(x2 - x1)}x${fmt(y2 - y1)} mm, floor Z ${fmt(f.floor_z_mm)}, depth ${fmt(f.depth_mm)} from the bottom face`,
        );
      } else if (f.start_depth_mm !== undefined) {
        report.push(
          `- drill: dia ${fmt(f.dia_mm ?? 0)} at (${fmt(f.centre_mm?.[0] ?? 0)},${fmt(f.centre_mm?.[1] ?? 0)}), depth ${fmt(f.depth_mm)} from the second-side pocket floor Z ${fmt(f.floor_z_mm - f.depth_mm)} (start depth ${fmt(f.start_depth_mm)} from the bottom face)`,
        );
      } else {
        report.push(
          `- drill: dia ${fmt(f.dia_mm ?? 0)} at (${fmt(f.centre_mm?.[0] ?? 0)},${fmt(f.centre_mm?.[1] ?? 0)}), depth ${fmt(f.depth_mm)} from the bottom face`,
        );
      }
    }
  }
  report.push(`\nPost-processing plan (${postProcess.length} steps — features the prismatic blank does not have):`);
  for (const e of postProcess) {
    const cnt = e.count ?? 1;
    const suffix = cnt > 1 ? ` (x${cnt} faces)` : "";
    report.push(
      `- [${e.method}] ${e.feature} ${e.params} at ${e.location}${suffix}: ${e.step}` +
        (e.cnc_alternative ? ` Alternative: ${e.cnc_alternative}` : ""),
    );
  }
  if (!postProcess.length) {
    report.push("- none — part is fully prismatic");
  }
  report.push("\nFlags — read before cutting:");
  report.push(flags.length ? flags.map((f) => `- ${f}`).join("\n") : "- none");
  const reportText = `${report.join("\n")}\n`;

  return { manifest, dxfLayers: finalDxfLayers, dxfText, report: reportText, manifestTxt, emissionLayers };
}

// ---------------------------------------------------------------------
// Driver: classify one STEP into a job
// ---------------------------------------------------------------------

/** The camwise CLI version (V4.7 owns the version; the Python
 * 2.0.0 is the V3 CLI's). */
export const CAMWISE_VERSION = "0.1.0";

/** sha256 of a file's bytes (hex). */
function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** The part label for a part name: the name minus a leading
 * P\d\d_ prefix (multi_part.py: prefix = P{i+1:02d}_{label}).
 * "P01_P01" -> "P01"; "machined" -> "machined". */
function partLabel(name: string): string {
  return name.replace(/^P\d{2}_/, "");
}

/** Classify one STEP file into a job dir (the Python
 * step_to_vcarve.py main() for one solid, plus the multi-part
 * assembly for N solids). Reads the STEP, classifies each
 * solid as-is, assembles the Job, and writes the per-part
 * artifacts (parts/<name>/{manifest.json, <name>.dxf,
 * manifest.txt, report.md}) plus job.json and its
 * byte-identical copy manifest.json — in full mode. Manifest
 * mode writes the manifests + reports, no DXF; dxf mode
 * writes the DXFs + reports, no manifests; check mode writes
 * nothing and returns the in-memory job.
 *
 * Part naming (multi_part.py, default no --parts): one solid
 * -> the STEP file's stem; N solids -> P01_P01, P02_P02, ...
 * (label P01, P02, ...). The per-part STEP files are V4.5's
 * (exportStep); this stage classifies the solids in memory.
 *
 * Throws CamwiseError: step_file_not_found (no such STEP),
 * step_unreadable (import fails), no_solids (no solid in the
 * STEP), fit_error (BRA-16: the part does not fit the given
 * material — nothing written), usage_error (bad material
 * spec). */
export async function classifyStep(
  kernel: Kernel,
  stepPath: string,
  config: ResolvedConfig,
  dir: JobDir,
  opts: ClassifyOptions = {},
): Promise<ClassifyResult> {
  // A dead kernel is an internal error, never step_unreadable
  // (v426kernelalloclean): without this, importStep's raw
  // deleted-object error is mapped to "STEP import failed"
  // below and the caller debugs the file instead of the kernel.
  if (!kernel.isAlive()) {
    throw new CamwiseError(
      "internal_error",
      `OCCT kernel deleted before classifying ${stepPath} — kernel object collected/disposed; create a fresh kernel and re-import`,
      2,
    );
  }
  let data: Buffer;
  try {
    data = readFileSync(stepPath);
  } catch {
    throw new CamwiseError("step_file_not_found", `STEP file not found: ${stepPath}`, 1);
  }
  const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  let shape: ShapeHandle;
  try {
    shape = kernel.importStep(bytes);
  } catch (e) {
    // The kernel's OcctError propagates untranslated; the
    // classifier maps it to the named step_unreadable error.
    const msg = e instanceof Error ? e.message : String(e);
    throw new CamwiseError("step_unreadable", `STEP import failed: ${msg}`, 1);
  }
  const solids = kernel.getSubShapes(shape, "solid");
  if (!solids.length) {
    throw new CamwiseError("no_solids", `no solids in STEP: ${stepPath}`, 1);
  }
  return classifySolids(kernel, solids, stepPath, config, dir, opts);
}

/** Classify already-imported solids (classifyStep's core,
 * without the file read + import). The callers that already
 * hold the solid in memory use this instead of round-tripping
 * it through exportStep + importStep: the round-trip is
 * lossy at the 1-ULP level — occt-wasm's STEP writer bakes
 * the shape's location into the vertex coordinates, and the
 * reader recomputes a line's parameter range from the
 * absolute endpoints (71.35 - 21.35 = 49.99999999999999,
 * not 50), which shifts the wire sample points and flips
 * 1-ULP sampled-area picks (pre-fuse, the profile-face pick:
 * eight_parts P03's moved DXF PROFILE_THRU ran the opposite
 * way from Python's, and both the multipart and CLI parities
 * failed on it; that pick is the fuse-failure fallback now,
 * but other sampled quantities keep the same sensitivity).
 * The in-memory solid keeps the exact [0, 50] range, so the
 * sampled quantities match Python's. `stepPath` is the on-disk STEP the
 * solid came from (written before the call) — it names the
 * part and supplies source_step / its sha256, exactly as
 * classifyStep does. */
export async function classifySolids(
  kernel: Kernel,
  solids: ShapeHandle[],
  stepPath: string,
  config: ResolvedConfig,
  dir: JobDir,
  opts: ClassifyOptions = {},
): Promise<ClassifyResult> {
  const resolved: Required<ClassifyOptions> = {
    tol: opts.tol ?? config.tol_mm,
    minTool: opts.minTool ?? config.min_tool_mm,
    maxDrill: opts.maxDrill ?? 20.0,
    only: opts.only ?? config.only ?? "",
    material: opts.material ?? config.material,
    deferMaterialFit: opts.deferMaterialFit ?? false,
    postMethodOverrides: opts.postMethodOverrides ?? {},
    mode: opts.mode ?? "full",
    autoOrient: opts.autoOrient ?? false,
    autoOrientChoice: opts.autoOrientChoice ?? null,
    normalizeZ: opts.normalizeZ ?? false,
    bed: opts.bed ?? null,
    signal: opts.signal ?? null,
    vcarveDetect: opts.vcarveDetect ?? config.vcarve_detect ?? true,
    toolplan: opts.toolplan ?? config.toolplan,
    vcarveInlay: opts.vcarveInlay ?? config.vcarve_inlay ?? null,
    finishBoundaryRaster: opts.finishBoundaryRaster ?? config.finish_boundary_raster ?? false,
    finishConstantScallopMm: opts.finishConstantScallopMm ?? config.finish_constant_scallop_mm ?? null,
    chamferFly: opts.chamferFly ?? config.chamfer_fly ?? null,
    countersinkFly: opts.countersinkFly ?? config.countersink_fly ?? null,
    roundoverFly: opts.roundoverFly ?? config.roundover_fly ?? null,
    dogboneRelief: opts.dogboneRelief ?? config.dogbone_relief ?? null,
    threadMilling: opts.threadMilling ?? config.thread_milling ?? null,
    engravingFly: opts.engravingFly ?? config.engraving_fly ?? null,
    toolCrib: opts.toolCrib ?? config.tool_crib ?? null,
  };
  let material: MaterialSpec | null;
  try {
    material = resolved.material === null ? null : parseMaterial(resolved.material);
  } catch (e) {
    throw new CamwiseError("usage_error", e instanceof Error ? e.message : String(e), 1);
  }

  if (solids.length !== 1) {
    progress(`WARNING: ${solids.length} solids in STEP, using first / all faces merged`);
  }
  const stem = basename(stepPath).replace(/\.step$/i, "");
  // Auto-orient (auto_orient.py, --auto-orient): analyze the
  // FIRST solid only (Python analyzes solids[0]), with the
  // analysis's own 0.01 default tol — the run's tol is not
  // passed. Dominant and unambiguous: rotate/flip it in place.
  // Ambiguous: B15 answers the question instead of leaving it
  // as a dead-end flag — a recorded choice (ClassifyOptions.
  // autoOrientChoice, --orient-choice) orients the solid with
  // orientSolid and is recorded on the job; no choice leaves
  // the as-is classification in place, labeled a GUESS in the
  // flag, with the options named so the user can answer on a
  // re-run. A choice with nothing to answer (auto-orient off,
  // or a decision that is not ambiguous) is refused with a
  // named usage_error — a choice that silently did nothing
  // would be worse than no choice. The rotated solid is a fresh
  // handle; the input handle stays alive until the caller's
  // checkpoint release, like the search's best solid.
  let autoOrientNote: string | null = null;
  let orientationChoice: OrientationChoiceRecord | null = null;
  if (resolved.autoOrient) {
    const decision = await analyzeOrientation(kernel, solids[0]!, 0.01, resolved.signal);
    if (decision.ambiguous) {
      const question = decision.notes.join("; ");
      const options = autoOrientChoices(decision);
      const choice = resolved.autoOrientChoice;
      if (choice === null) {
        autoOrientNote =
          `AUTO-ORIENT AMBIGUOUS — classified as-is (GUESS — no orientation choice recorded), check orientation: ` +
          `${question}; answer with --orient-choice ${options.join(" | ")}`;
        orientationChoice = { part: stem, question, options, choice: null, applied: null };
      } else {
        const resolvedChoice = applyAutoOrientChoice(decision, choice);
        if (resolvedChoice === null) {
          autoOrientNote =
            `AUTO-ORIENT CHOICE RECORDED — as-is (user confirmed the as-modelled orientation): ${question}`;
          orientationChoice = { part: stem, question, options, choice: "as-is", applied: null };
        } else {
          const oriented = orientSolid(kernel, solids[0]!, { ...decision, ...resolvedChoice });
          solids[0] = oriented.solid;
          const appliedText =
            oriented.applied.length > 0 ? oriented.applied.join("; ") : "already up — no rotation";
          autoOrientNote =
            `AUTO-ORIENT CHOICE RECORDED — ${choice} side up (${appliedText}): ${question}`;
          orientationChoice = { part: stem, question, options, choice, applied: oriented.applied };
        }
      }
    } else if (resolved.autoOrientChoice !== null) {
      throw new CamwiseError(
        "usage_error",
        `orientation is not ambiguous — auto-orient decided ${decision.axis}${decision.flip ? " (flipped)" : ""}; --orient-choice has nothing to answer`,
        1,
      );
    } else if (decision.dominant) {
      solids[0] = orientSolid(kernel, solids[0]!, decision).solid;
    }
  } else if (resolved.autoOrientChoice !== null) {
    throw new CamwiseError(
      "usage_error",
      `--orient-choice ${resolved.autoOrientChoice} needs --auto: without auto-orient there is no orientation question to answer`,
      1,
    );
  }
  // B4 (V4.25): bottom-align the single solid (translate so
  // z_min = 0) BEFORE classifying, so the manifest / job / DXF /
  // report are all generated in the bottom-aligned frame the
  // generator, sim, post, and validator assume (B16). Runs after
  // auto-orient, so the shift is measured on the oriented solid
  // (the oriented solid's z_min, like orient()'s bottom-align
  // after its transform). Single-solid only: a multi-solid call
  // classifies the solids in their shared frame, and translating
  // each would destroy their relative Z positions. Already
  // bottom-aligned (|z_min| <= 1e-9, e.g. the machined plate at
  // exactly 0) is left untouched — no kernel call, no 1-ULP
  // perturbation of the geometry. The translated solid is a
  // fresh handle, like the auto-oriented one above.
  if (resolved.normalizeZ && solids.length === 1) {
    const zmin = solidBoundingBox(kernel, solids[0]!).zmin;
    if (Math.abs(zmin) > 1e-9) {
      solids[0] = kernel.translate(solids[0]!, 0, 0, -zmin);
    }
  }
  const mode = resolved.mode;

  const partManifests: PartManifest[] = [];
  const partDxfs: Map<string, ClassSeg[]>[] = [];
  const partInfos: PartInfo[] = [];
  const jobLayers: JobLayer[] = [];
  const jobFlags: string[] = [];
  for (let i = 0; i < solids.length; i++) {
    // Cancellation lands per solid (V4.10 slice C) — one solid
    // is seconds of classification on a big job. The yield
    // lets the cancel land between solids even when the
    // face-loop yields above did not (a solid with few faces
    // yields rarely); the check then throws before the next
    // solid starts.
    throwIfCancelled(opts.signal);
    await yieldToEventLoop();
    // Kernel liveness lands per solid too (v426kernelalloclean):
    // heavy allocation in classifier measurement between solids
    // can let occt-wasm's FinalizationRegistry delete the raw
    // kernel object (pinchloberecord §4.5), and without this
    // assert the death surfaces as a raw Embind deleted-object
    // error mid-readFaces on the next solid. Measurement code
    // stays allocation-lean (pocketInradius's grid is scalar
    // per cell); this seam only names the failure at the solid
    // boundary. No recreate here: the kernel is caller-owned
    // and its shapes are gone with it.
    if (!kernel.isAlive()) {
      throw new CamwiseError(
        "internal_error",
        `OCCT kernel deleted before solid ${i + 1}/${solids.length} of ${stepPath} — kernel object collected/disposed between solids; create a fresh kernel and re-import`,
        2,
      );
    }
    const solid = solids[i]!;
    const name = solids.length === 1 ? stem : `P${String(i + 1).padStart(2, "0")}_P${String(i + 1).padStart(2, "0")}`;
    let classified: Awaited<ReturnType<typeof classifySolid>>;
    try {
      // The auto-orient note seeds only the first part's flags
      // (Python analyzes solids[0] and flags its manifest).
      classified = await classifySolid(kernel, solid, stepPath, resolved, material, i === 0 ? autoOrientNote : null);
    } catch (e) {
      // The fit-or-error failure (BRA-16): named, exit 1, and
      // nothing written — the Python returns 1 with no outputs.
      if (e instanceof Error && e.message.startsWith("ERROR: part does not fit material")) {
        throw new CamwiseError("fit_error", e.message, 1);
      }
      throw e;
    }
    const { manifest, dxfLayers, dxfText, report, manifestTxt, emissionLayers } = classified;
    partManifests.push(manifest);
    partDxfs.push(dxfLayers);
    const st = manifest.stock;
    partInfos.push({
      name,
      label: partLabel(name),
      flip_x: false,
      flip_y: false,
      footprint_mm: [pyRound(st.x_max - st.x_min, 3), pyRound(st.y_max - st.y_min, 3)],
      height_mm: st.thickness,
      holes: manifest.holes,
      layers: manifest.layers.map((L) => L.layer),
      // orientation_search: absent until the search runs (V4.5).
      pocket_count: manifest.pocket_count,
      // Second-side census (v428bottomcensus), conditional.
      ...(manifest.bottom_features ? { bottom_features: manifest.bottom_features } : {}),
      // profile_tool_dia_mm: 0 until the plan runs (V4.6).
      profile_tool_dia_mm: 0,
      rotate_z_deg: 0,
      pack_rotate_z_deg: 0,
      stock: {
        x_min: st.x_min,
        y_min: st.y_min,
        x_max: st.x_max,
        y_max: st.y_max,
        z_min: st.z_min,
        z_max: st.z_max,
        thickness: st.thickness,
      },
      // Scene position until layout() (V4.6) places the part.
      x_mm: st.x_min,
      y_mm: st.y_min,
      z_top: manifest.z_top,
    });
    // The job's layers are the classifier-EMISSION order, not
    // the manifest's no-plan order: the single-part path plans
    // on the job layers, and Python's single path plans on the
    // layers as classified (the plan's cut-order tie-break is
    // the input index). The per-part manifest keeps the
    // no-plan order (the multi path merges the manifests, and
    // orient() rebuilds the job layers from them anyway).
    for (const L of emissionLayers) {
      // Assemble seam (v426producerstatsseams): the rest spread
      // shares the est object with the manifest layer, so
      // sanitize in place before the copy — both records drop
      // hostile vcarve stats, legit records are byte-identical.
      sanitizeVCarveStatsInPlace(L.est);
      const { layer, ...rest } = L;
      // depends_on names a layer in the same part: it takes
      // the prefix too (multi_part.py:343/542 prefixes it at
      // both merge sites). Without it the drill never sees
      // its pocket in the plan's layer set and plunges from
      // the top instead of rapiding down (V4.6: eight_parts
      // P08 DRILL_D8.00_D6.00_START5.00 estimated 3.5 s, not
      // 1.7 s, until the prefix landed).
      jobLayers.push({
        layer: `${name}__${layer}`,
        part: name,
        ...rest,
        ...(L.depends_on ? { depends_on: `${name}__${L.depends_on}` } : {}),
      });
    }
    jobFlags.push(...manifest.flags);

    if (mode === "check") continue;
    const partDir = join(dir.root, "parts", name);
    mkdirSync(partDir, { recursive: true });
    if (mode === "full" || mode === "manifest") {
      // The per-part manifest is Python's json.dumps(indent=2):
      // no trailing newline.
      writeFileSync(join(partDir, "manifest.json"), JSON.stringify(manifest, null, 2));
      writeFileSync(join(partDir, "manifest.txt"), manifestTxt);
    }
    if (mode === "full" || mode === "dxf") {
      if (dxfText !== null) writeFileSync(join(partDir, `${name}.dxf`), dxfText);
    }
    writeFileSync(join(partDir, "report.md"), report);
  }

  // The job: the merged shape (V4.3 Job), with the not-yet-run
  // fields null (see lib/model/job.ts). The per-part suggested
  // materials stay in the per-part manifests; the job's
  // suggested_material is the PACKED sheet, which layout()
  // (V4.6) suggests.
  const job: Job = {
    job_version: 2,
    job_id: dir.jobId,
    cli_version: CAMWISE_VERSION,
    created_at: new Date().toISOString(),
    source_step: stepPath,
    source_step_sha256: sha256File(stepPath),
    units: "mm",
    clamp_margin_mm: config.clamp_margin_mm,
    config_snapshot: null,
    z_zero: config.z_zero,
    // V4.21a: the sheet's grain direction, emitted only when
    // supplied — a job without grain is byte-identical to
    // before (the V4.17 conditional-emission pattern).
    ...(config.grain_direction !== null ? { grain_direction: config.grain_direction } : {}),
    material,
    parts: partInfos,
    layers: jobLayers,
    layout: [],
    spacing: null,
    suggested_material: null,
    tool_plan: { chosen: "", error: null, plans: [] },
    toolpaths: null,
    workholding: null,
    gcode: [],
    sim: null,
    validation: null,
    flags: jobFlags,
    // B15: the recorded answer to an AUTO-ORIENT AMBIGUOUS
    // question, emitted only when auto-orient was ambiguous —
    // a job without one is byte-identical to before (the V4.17
    // conditional-emission pattern).
    ...(orientationChoice !== null ? { orientation_choice: orientationChoice } : {}),
    cut_order: ["drill", "pocket", "profile"],
    inputs_embedded: false,
    registration_pins: null,
    usable_area_mm: null,
    machine_profile: null,
    outputs: [],
  };

  if (mode === "check") {
    return { job, parts: partManifests, dxfs: partDxfs };
  }
  // outputs (§3.3): every file the job wrote, each with a
  // sha256, sorted by relative path. job.json and the
  // top-level manifest.json are excluded: manifest.json is a
  // byte-identical copy of job.json, so its hash equals
  // job.json's hash, which cannot list itself.
  const outputs: JobOutput[] = [];
  if (mode === "full" || mode === "manifest") {
    for (let i = 0; i < partInfos.length; i++) {
      const name = partInfos[i]!.name;
      const partDir = join(dir.root, "parts", name);
      outputs.push(
        { file: `parts/${name}/manifest.json`, sha256: sha256File(join(partDir, "manifest.json")) },
        { file: `parts/${name}/manifest.txt`, sha256: sha256File(join(partDir, "manifest.txt")) },
        { file: `parts/${name}/report.md`, sha256: sha256File(join(partDir, "report.md")) },
      );
    }
  }
  if (mode === "full" || mode === "dxf") {
    for (let i = 0; i < partInfos.length; i++) {
      const name = partInfos[i]!.name;
      outputs.push({
        file: `parts/${name}/${name}.dxf`,
        sha256: sha256File(join(dir.root, "parts", name, `${name}.dxf`)),
      });
    }
  }
  outputs.sort((a, b) => compareRelPaths(a.file, b.file));
  job.outputs = outputs;
  if (mode === "full" || mode === "manifest") {
    // writeJob writes the 2-space JSON + trailing newline and
    // the byte-identical manifest.json copy (V3.2).
    writeJob(dir, job);
  }
  return { job, parts: partManifests, dxfs: partDxfs };
}
