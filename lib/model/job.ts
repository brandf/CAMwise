// The job model — one canonical TypeScript type for job.json
// (V4_SCOPE.md §3.2).
//
// Today the shape of job.json is implicit: Python dicts on one
// side, TS readers on the other, each re-deriving the fields it
// needs (geometry.ts re-derives layer Z math, toolpaths.ts
// re-derives the single-part normalisation). V4 defines the model
// once, here, and every layer — CLI, server, view, sim, posts —
// consumes this type.
//
// Grounding: every field below is read off a real job file
// (job 20261126-175634-real-container, job_version 3, the V3.10
// acceptance refresh). A field whose shape the file does not pin
// down is marked with the item that defines it. The job dir stays
// the source of truth (V2 rule, unchanged): stages pass typed
// values in-process and persist to the job dir at stage
// boundaries, so rerun, resume, and the UI's direct reads of the
// dir keep working.
//
// Two facts the file corrects: (1) there IS a top-level z_zero
// field — the acceptance job carries z_zero: "top" (and
// _assemble_job writes it from the config snapshot); the V4.3
// note saying otherwise misread the file. (2) the job frame
// stays Z=0 at the bottom of stock internally — only the view
// and the posts render in the job's Z-zero frame
// (docs-v3/z_zero.md).

import type { ClampContactType, ClampEntry, GrainDirection, Machine, PartGrain, FlipProbeConfig, StockProbeConfig, ZZero } from "./config.ts";
import type { FluteDirection } from "./tools.ts";
import type { ToolDefaultsSource, ToolHolder } from "./tool_crib.ts";
import type { FeedsDerivation } from "./feeds_speeds.ts";
import type { ThreadMillingRecord } from "./thread_milling.ts";
import type { KeyholeSlotRecord } from "./keyhole_slot.ts";
import type { TslotGrooveRecord } from "./tslot_groove.ts";
import type { DovetailGrooveRecord } from "./dovetail_groove.ts";
import type { FlutingGrooveRecord } from "./fluting_groove.ts";
import type { DadoGrooveRecord } from "./dado_groove.ts";
import type { MortiseEdgeRecord } from "./mortise_edge.ts";
import type { TenonEdgeRecord } from "./tenon_edge.ts";
import type { BiscuitSlotRecord } from "./biscuit_slot.ts";
import type { PocketScrewRecord } from "./pocket_screw.ts";
import type { HingeCupRecord } from "./hinge_cup.ts";
import type { CamLockRecord } from "./cam_lock.ts";
import type { ShelfPinRecord } from "./shelf_pin.ts";
import type { FoldVgrooveRecord } from "./fold_vgroove.ts";
import type { VentSlotRecord } from "./vent_slot.ts";
import type { OrringGrooveRecord } from "./orring_groove.ts";
import type { KerfBendRecord } from "./kerf_bend.ts";
import type { CommonLineRecord } from "./common_line.ts";
import type { PencilTraceRecord } from "./pencil_trace.ts";
import type { WaterlineRecord } from "./waterline.ts";
import type { FlowlineRecord } from "./flowline.ts";
import type { PeckDrillRecord } from "./peck_drill.ts";
import type { SpotDrillRecord } from "./spot_drill.ts";
import type { ReamerFinishRecord } from "./reamer_finish.ts";
import type { RigidTappingRecord } from "./rigid_tapping.ts";
import type { HelicalBoreRecord } from "./helical_bore.ts";
import type { TrochoidalSlotRecord } from "./trochoidal_slot.ts";
import type { RampEntryRecord } from "./ramp_entry.ts";
import type { PlungeRoughingRecord } from "./plunge_roughing.ts";
import type { SpiralFinishRecord } from "./spiral_finish.ts";
import type { FlatlandFinishRecord } from "./flatland_finish.ts";
import type { LeadInOutRecord } from "./lead_in_out.ts";
import type { OnionSkinRecord } from "./onion_skin.ts";
import type { OgeeEdgeRecord } from "./ogee_edge.ts";
import type { CoveEdgeRecord } from "./cove_edge.ts";
import type { BeadEdgeRecord } from "./bead_edge.ts";
import type { ThumbnailEdgeRecord } from "./thumbnail_edge.ts";
import type { AstragalEdgeRecord } from "./astragal_edge.ts";
import type { OvoloEdgeRecord } from "./ovolo_edge.ts";
import type { ScotiaEdgeRecord } from "./scotia_edge.ts";
import type { CavettoEdgeRecord } from "./cavetto_edge.ts";
import type { TonguegrooveEdgeRecord } from "./tonguegroove_edge.ts";
import type { FingerjointEdgeRecord } from "./fingerjoint_edge.ts";
import type { HalflapEdgeRecord } from "./halflap_edge.ts";
import type { RabbetEdgeRecord } from "./rabbet_edge.ts";
import type { BridleEdgeRecord } from "./bridle_edge.ts";
export type { ThreadMillingRecord };
import type { ContourArcCluster, DogboneCensus, DogboneReliefRecord, EngravingRecord, FilledTrimRecord, FinishSurface, PartialChamferSpan, PartialRoundoverSpan, PocketNotch } from "../geometry/index.ts";

/** The job format version. JOB_VERSION is the latest (3);
 * a plan-time job is v2 (no toolpaths yet) and is readable —
 * the v3 schema's rule is toolpaths present ⟺ job_version 3
 * (job_model_v3.md §10), so the plan publishes 2 and the
 * toolpaths command bumps it to 3. v1 jobs are not readable. */
export const JOB_VERSION = 3 as const;
export type JobVersion = 2 | 3;

/** A 2D size as [width, depth] in mm. */
export type FootprintMm = [number, number];

/** One hole in a part (classifier output). Pinned by V4.4 to
 * the four kinds the classifier emits (step_to_vcarve.py):
 * thru, blind_top (opens on the top face), blind_bottom (opens
 * on the bottom face), internal (opens on an intermediate face
 * — drilled from a pocket floor, or no toolpath). */
export interface HoleInfo {
  cx: number;
  cy: number;
  dia: number;
  kind: "thru" | "blind_top" | "blind_bottom" | "internal";
  z0: number;
  z1: number;
}

/** One bottom-side feature in the second-side census
 * (v428bottomcensus, F2a): a pocket or drill whose floor
 * normal is -Z, so it opens on the bottom face (or on a
 * bottom pocket's ceiling) and no toolpath in the top setup
 * cuts it. The census names it as second-side work with its
 * geometry — type, footprint, depth — so the agent reports
 * it with evidence instead of silently omitting it; side-B
 * toolpaths and flip planning are later slices (F2b/F2c).
 * `footprint_mm` is [x1, y1, x2, y2] in the part's local
 * frame (the pocket floor's bbox, or the drill disc's);
 * `depth_mm` is from the bottom face for a pocket and from
 * its opening for a drill; `floor_z_mm` is the pocket
 * ceiling / drill top Z. Pocket records carry `area_mm2`
 * (the floor face area — annular when a boss island stands
 * in the pocket); drill records carry `centre_mm`/`dia_mm`,
 * plus `start_depth_mm` (opening depth from the bottom
 * face) when the drill opens on a bottom pocket's ceiling
 * rather than the bottom face itself. Conditionally emitted
 * (the V4.17 pattern): a one-sided part carries no
 * bottom_features key at all, byte-identical to before. */
export interface BottomFeature {
  type: "pocket" | "drill";
  side: "bottom";
  footprint_mm: [number, number, number, number];
  depth_mm: number;
  floor_z_mm: number;
  area_mm2?: number;
  centre_mm?: [number, number];
  dia_mm?: number;
  start_depth_mm?: number;
  /** Non-rectangular pocket records only (v428sidebnonrect,
   * F2e): the floor outline polygon (outer wire + boss
   * island inners, sampled/simplified by the classifier)
   * the side-B clearing flies in the mirrored frame.
   * Absent on rectangular pockets (footprint+area already
   * prove the rectangle — byte-identical to F2c) and on
   * drills. A non-rectangular pocket WITHOUT a valid
   * outline (legacy census, degenerate record) is named
   * not-flown, never bbox-cut. */
  outline_mm?: BottomOutline;
  /** Recorded narrowest-passage cap (v428keyholeslot):
   * the side-B clearing tool must fit this width even
   * when the outline's inscribed width is wider (a
   * keyhole entry disc over a narrow slot — a tool
   * sized to the disc cuts the retaining lip strips).
   * Absent = inscribed/bbox width as before. */
  min_width_mm?: number;
  /** Measured peck cycle (v428peckdrill): present only
   * on a bottom drill the opt-in classifier measured as
   * deep (ratio >= 3) with a recorded drill — the
   * side-B layer carries it in est.peckdrill and flies
   * the measured increments, never a bore. Absent
   * elsewhere (generic bottom drill byte-identical). */
  peckdrill?: PeckDrillRecord;
  /** Spot drill (v428spotdrill): present only on a
   * bottom drill the opt-in classifier measured with
   * a recorded spot/center drill — the side-B spot
   * layer carries it in est.spotdrill and flies
   * before the side-B drill, never an endmill/V-bit.
   * Absent elsewhere (generic bottom drill
   * byte-identical). */
  spotdrill?: SpotDrillRecord;
  /** Reamer finish (v428reamerfinish): present only
   * on a bottom drill the opt-in classifier measured
   * with a recorded reamer — side-B drills undersize
   * then reams to final dia, never an endmill/drill
   * substituted. Absent elsewhere (generic bottom
   * drill byte-identical). */
  reamerfinish?: ReamerFinishRecord;
  /** Rigid tapping (v428rigidtapping): present only
   * where the opt-in classifier measured a tap-drill
   * hole with a recorded tap — side-B rigid-taps the
   * bottom hole after its tap drill, never an
   * endmill/thread-mill substituted. Absent elsewhere
   * (generic drill byte-identical). */
  rigidtapping?: RigidTappingRecord;
  /** Helical bore (v428helicalbore): present only on
   * a bottom drill the opt-in classifier measured as
   * a precision bore (dia 12..20) with a recorded
   * endmill — the side-B layer carries it in
   * est.helicalbore and flies the recorded pitch,
   * never a drill. Absent elsewhere (generic bottom
   * drill byte-identical). */
  helicalbore?: HelicalBoreRecord;
  /** Trochoidal slot (v428trochoidalslot): present
   * only on a bottom pocket the opt-in classifier
   * measured as a narrow slot with a recorded
   * endmill — the side-B layer carries it in
   * est.trochoidalslot and flies the measured loops.
   * Absent elsewhere (generic bottom pocket
   * byte-identical). */
  trochoidalslot?: TrochoidalSlotRecord;
  /** Ramp entry (v428rampentry): present only on a
   * bottom pocket the opt-in classifier measured
   * with a recorded endmill + ramp angle — the
   * side-B layer carries it in est.rampentry and
   * flies the measured ramp entry. Absent elsewhere
   * (generic bottom pocket byte-identical). */
  rampentry?: RampEntryRecord;
  /** Plunge roughing (v428plungeroughing): present
   * only on a bottom pocket the opt-in classifier
   * measured as a deep pocket with a recorded
   * endmill + grid/allowance — the side-B layer
   * carries it in est.plungeroughing and flies the
   * measured plunge grid + finish. Absent elsewhere
   * (generic bottom pocket byte-identical). */
  plungeroughing?: PlungeRoughingRecord;
  /** Spiral finish (v428spiralfinish): present only
   * on a bottom pocket the opt-in classifier
   * measured as a circular disc with a recorded
   * ball-nose/endmill + stepover — the side-B layer
   * carries it in est.spiralfinish and flies the
   * measured spiral. Absent elsewhere (generic
   * bottom pocket byte-identical). */
  spiralfinish?: SpiralFinishRecord;
  /** Flatland finish (v428flatlandfinish): present
   * only on a bottom pocket the opt-in classifier
   * measured as one of >= 2 terraced flat levels
   * with a recorded ball-nose/endmill + stepover —
   * the side-B layer carries it in
   * est.flatlandfinish and flies the measured
   * raster. Absent elsewhere (generic bottom
   * pocket byte-identical). */
  flatlandfinish?: FlatlandFinishRecord;
}

/** A bottom pocket floor outline (v428sidebnonrect):
 * closed polygons as [x, y] vertices in the same frame as
 * the carrying record's footprint (part-local in the
 * census, sheet frame after layout, side-A sheet frame on
 * the synthetic job layer). No repeated closing vertex. */
export interface BottomOutline {
  outer: [number, number][];
  inners: [number, number][][];
}

/** One dowel-pin registration hole (v428flipreg, F2b): sheet
 * coordinates, drilled through the stock into the spoilboard
 * on side A; the pair is mirror-symmetric about the flip
 * centreline, so after the flip the holes swap onto the same
 * dowel pins. */
export interface FlipRegistrationHole {
  x_mm: number;
  y_mm: number;
  diameter_mm: number;
  depth_mm: number;
  through: true;
}

/** One bottom feature mapped through the flip frame
 * (v428flipreg): side-A centre/footprint in sheet coordinates
 * and the exact mirrored side-B coordinates the second setup
 * cuts at (F2c toolpaths consume these; none are emitted yet). */
export interface FlipBottomFeature {
  part: string;
  type: "pocket" | "drill";
  depth_mm: number;
  floor_z_mm: number;
  side_a_centre_mm: [number, number];
  side_b_centre_mm: [number, number];
  side_a_footprint_mm: [number, number, number, number];
  side_b_footprint_mm: [number, number, number, number];
  /** Drill records only (v428sidebtoolpaths): the hole
   * diameter and, when it opens on a bottom pocket's
   * ceiling, its start depth from the bottom face — the
   * side-B drill layer's inputs. Absent on pockets. */
  dia_mm?: number;
  start_depth_mm?: number;
  /** Pocket records only: floor area, the rectangularity
   * proof the side-B pocket gate reads (area == footprint
   * bbox area means the floor fills its bbox). */
  area_mm2?: number;
  /** Non-rectangular pocket records only (v428sidebnonrect):
   * the floor outline in side-A sheet coordinates and its
   * exact mirror in the side-B frame — the guide layer
   * draws the side-B outline, sim verify checks the mirror. */
  side_a_outline_mm?: BottomOutline;
  side_b_outline_mm?: BottomOutline;
}

/** The flip-registration plan for one sheet (v428flipreg,
 * F2b): a mirror-symmetric dowel-hole pair + the fence datum
 * edge that stays against the fence through the flip + the
 * mirrored side-B frame, computed by the agent; the human
 * executes the physical flip. `status: "refused"` names why
 * no clear pair exists (holes colliding with parts/clamps, no
 * layout placement, no sheet size) and carries a DO NOT FLIP
 * instruction instead of holes — never a silent overlap.
 * `relocated` records that the preferred pair collided and
 * the search moved it, with the collider named.
 * `clamp_collision_checked` is false on the layout-time plan
 * (clamps unknown until guides) and true once guides finalises
 * it against the placed clamps. */
export interface FlipSheetPlan {
  sheet: number;
  status: "ready" | "refused";
  reason: string | null;
  sheet_mm: [number, number] | null;
  thickness_mm: number | null;
  frame: {
    axis: "vertical" | "horizontal";
    centreline_mm: number | null;
    formula: string | null;
  };
  fence_datum: {
    edge: "bottom" | "left";
    line: string;
    instruction: string;
  };
  registration_holes: FlipRegistrationHole[];
  hole_separation_mm: number | null;
  relocated: boolean;
  relocation_reason: string | null;
  clamp_collision_checked: boolean;
  bottom_features: FlipBottomFeature[];
  flip_instruction: string;
}

/** The job's flip registration (v428flipreg, F2b): one sheet
 * plan per sheet carrying bottom features. Conditionally
 * emitted (the V4.17 pattern): a one-sided job carries no
 * flip_registration key at all, byte-identical to before. */
export interface FlipRegistration {
  status: "ready" | "refused";
  sheets: FlipSheetPlan[];
}

/** One orientation candidate, per part (the orientation search
 * ranks all six axis-aligned orientations). `score` is the
 * ranked minutes + penalties (the number the search sorts by);
 * cut_minutes is the plan time alone. `grain_minutes` is the
 * V4.21b grain term, conditionally present: absent when the term
 * is zero (no grain recorded, or a square footprint), so a
 * no-grain job's recorded search is byte-identical to before. */
export interface OrientationScore {
  orientation: string;
  flip: boolean;
  cut_minutes: number;
  grain_minutes?: number;
  score: number;
  flags: number;
  layers: number;
  holes_not_from_top: number;
  pockets_not_from_top: number;
  /** Post-processing plan for this orientation (router_table etc.). */
  post: Record<string, unknown>;
}

/** One orientation the search pruned without classifying
 * (orient_search.py): it does not fit the material. */
export interface PrunedOrientation {
  orientation: string;
  reason: string;
  height_mm: number;
  footprint_mm: FootprintMm;
}

/** The orientation search result recorded on a part. `ranked`
 * is a LIST, best first (not a record — the V4.3 type said
 * Record and was wrong); `pruned` is likewise a list. The
 * field is ABSENT on a part when no search ran (eight_parts:
 * no --auto, no orientation_search key) — V4.5 fills it. */
export interface OrientationSearchResult {
  best: string;
  best_score: number;
  pruned: PrunedOrientation[];
  ranked: OrientationScore[];
}

/** The part's placed bounds on the sheet (the stock the sim runs
 * against is derived from these, never re-measured). */
export interface PartStock {
  thickness: number;
  x_max: number;
  x_min: number;
  y_max: number;
  y_min: number;
  z_max: number;
  z_min: number;
}

/** A part excluded from a job for not fitting the given
 * material (B8, V4.25): `part` is the name the part would
 * have had in the job (its P<nn>_<label> prefix), `reason`
 * is the fit failure that excluded it (the orientation
 * search's "no orientation fits" message, or the
 * prepare-phase height / footprint message). */
export interface ExcludedPart {
  part: string;
  reason: string;
}

/** One part in a job (classifier output). */
export interface PartInfo {
  name: string;
  label: string;
  flip_x: boolean;
  flip_y: boolean;
  footprint_mm: FootprintMm;
  height_mm: number;
  /** The searched solid's bounding box in the part's local
   * frame, UNROUNDED. The classifier rounds stock to 3 dp,
   * which loses the ~1e-7 OCCT noise that decides ceil
   * boundaries (suggestMaterial) and tie-breaks downstream
   * (the generator's profile entry point). Set by orient();
   * layout() and the merged-DXF builder translate from this,
   * not from stock, so the sheet-frame geometry carries the
   * raw values the way runMultiPart's moved-solid classify
   * does. Absent on jobs that never ran orient()
   * (classify-only). */
  raw_bbox_mm?: {
    x_min: number;
    y_min: number;
    z_min: number;
    x_max: number;
    y_max: number;
    z_max: number;
  };
  holes: HoleInfo[];
  layers: string[];
  /** Present only once the orientation search has run (V4.5);
   * absent when the part was classified as-is. */
  orientation_search?: OrientationSearchResult;
  /** The part's resolved part_grain axis, carried from the
   * orient stage (v428grainorient): patterns resolve
   * against the pre-search identity (classify name/label,
   * entry label) because final part numbers are
   * footprint-area order after the search, and the axis
   * rides through that renumber so the part oriented
   * grain-legal is the part layout packs grain-held.
   * Present only on constrained parts of an auto-search
   * job; absent otherwise (layout then resolves patterns
   * against final names, the pre-existing behaviour). */
  grain_axis?: GrainDirection;
  pack_rotate_z_deg: number;
  pocket_count: number;
  /** The second-side census (v428bottomcensus): present only
   * when the part has bottom-side features; absent on a
   * one-sided part. Coordinates are the classifying frame's,
   * like `holes`. */
  bottom_features?: BottomFeature[];
  /** Null when the part has no profile layer (no kerf to
   * space by) or the layout is scene (no pre-pass ran). */
  profile_tool_dia_mm: number | null;
  rotate_z_deg: number;
  stock: PartStock;
  /** Null for scene layout (no placement — the part keeps
   * its scene XY). */
  x_mm: number | null;
  y_mm: number | null;
  z_top: number;
}

/** What a layer cuts. "finish" is a finish pass on a pocket
 * (toolplan finish_pockets); "bore" is a helical bore; "facing"
 * is the B16 facing pocket over a part's outer outline, from
 * the stock top down to the part top; "vcarve" is a V-bit
 * engraving pass (V4.16) — the bit sinks until its flutes touch
 * both sides of the outline. */
export type LayerOperation = "pocket" | "profile" | "drill" | "bore" | "finish" | "facing" | "vcarve" | "chamfer" | "countersink" | "roundover" | "engraving" | "thread_milling" | "keyhole" | "tslot" | "dovetail" | "fluting" | "ogee" | "cove" | "bead" | "thumbnail" | "astragal" | "ovolo" | "scotia" | "cavetto" | "tonguegroove" | "fingerjoint" | "halflap" | "rabbet" | "dado" | "mortise" | "tenon" | "biscuit" | "pocketscrew" | "hingecup" | "camlock" | "shelfpin" | "ventslot" | "orringgroove" | "kerfbend" | "penciltrace" | "waterline" | "flowline" | "commonline" | "foldvgroove" | "bridle" | "spotdrill" | "reamerfinish" | "rigidtapping";

/** Roundover ball-nose pass count (v428roundoverfly):
 * contour levels at equal phi steps on the arc centre
 * locus, priced from the named scallop (cusp) target.
 * Adjacent ball passes on a convex arc of radius R
 * leave a cusp of step^2/8 * (1/rb + 1/R) (the ball
 * curvature and the arc curvature add), so the arc
 * step that meets the target is
 * sqrt(8*scallop / (1/rb + 1/R)); intervals cover the
 * quarter arc (pi/2 * R), passes = intervals + 1 (both
 * tangent endpoints fly). One rule for classifier,
 * estimator and generator — never forked. Returns
 * null on unusable inputs. */
export function roundoverPassCount(
  radiusMm: number,
  ballDiaMm: number,
  scallopMm: number,
): { passes: number; stepoverMm: number } | null {
  const rb = ballDiaMm / 2;
  if (
    !Number.isFinite(radiusMm) || radiusMm <= 0 ||
    !Number.isFinite(rb) || rb <= 0 ||
    !Number.isFinite(scallopMm) || scallopMm <= 0
  ) {
    return null;
  }
  const step = Math.sqrt((8 * scallopMm) / (1 / rb + 1 / radiusMm));
  const arc = (Math.PI / 2) * radiusMm;
  const intervals = Math.max(1, Math.ceil(arc / step));
  return { passes: intervals + 1, stepoverMm: arc / intervals };
}

/** Roundover ball envelope (v428roundoverfly): lowest
 * ball surface at plan distance s outside the top
 * contour, over the recorded contour passes on the arc
 * centre locus, capped at zTop. Infinity where no pass
 * reaches. One rule for sim intended-floor and void —
 * never forked. Design surface for s<=R is
 * zTop-R+sqrt(R^2-s^2); envelope sits scallop-high
 * above it in-band and forms the groove/ledge removal
 * surface for s>R. */
export function roundoverBallEnvelopeMm(
  sMm: number,
  radiusMm: number,
  ballDiaMm: number,
  passes: number,
  zTopMm: number,
): number {
  const rb = ballDiaMm / 2;
  if (
    !Number.isFinite(sMm) || sMm < 0 ||
    !Number.isFinite(radiusMm) || radiusMm <= 0 ||
    !Number.isFinite(rb) || rb <= 0 ||
    !Number.isInteger(passes) || passes < 2 ||
    !Number.isFinite(zTopMm)
  ) return Infinity;
  let best = Infinity;
  for (let i = 0; i < passes; i++) {
    const phi = (i / (passes - 1)) * (Math.PI / 2);
    const sc = (radiusMm + rb) * Math.sin(phi);
    const ds = sMm - sc;
    if (Math.abs(ds) >= rb) continue;
    const zc = zTopMm - radiusMm + (radiusMm + rb) * Math.cos(phi);
    const z = zc - Math.sqrt(rb * rb - ds * ds);
    if (z < best) best = z;
  }
  return Math.min(zTopMm, best);
}

/** Pocket floor-fillet ball-nose pass count
 * (v428pocketfloorfillet): contour levels at equal phi
 * steps on the concave arc centre locus (ball centre
 * R-rb from the fillet arc centre). Adjacent ball
 * passes on a concave arc leave a cusp of
 * step^2/8 * (1/rb - 1/R) (ball curvature less arc
 * curvature), so the arc step meeting the scallop
 * target is sqrt(8*scallop / (1/rb - 1/R)); intervals
 * cover the quarter arc, passes = intervals + 1. A
 * ball that does not fit the fillet (rb > R) prices
 * null — it would gouge the concave arc; rb = R is
 * the form case, one pass on the arc centre locus.
 * One rule for classifier, estimator, generator and
 * sim plausibility — never forked. */
export function pocketFloorPassCount(
  radiusMm: number,
  ballDiaMm: number,
  scallopMm: number,
): { passes: number; stepoverMm: number } | null {
  const rb = ballDiaMm / 2;
  if (
    !Number.isFinite(radiusMm) || radiusMm <= 0 ||
    !Number.isFinite(rb) || rb <= 0 || rb > radiusMm + 1e-9 ||
    !Number.isFinite(scallopMm) || scallopMm <= 0
  ) {
    return null;
  }
  const arc = (Math.PI / 2) * radiusMm;
  if (rb >= radiusMm - 1e-9) return { passes: 1, stepoverMm: arc };
  const step = Math.sqrt((8 * scallopMm) / (1 / rb - 1 / radiusMm));
  const intervals = Math.max(1, Math.ceil(arc / step));
  return { passes: intervals + 1, stepoverMm: arc / intervals };
}

/** Pocket floor-fillet ball envelope
 * (v428pocketfloorfillet): lowest ball surface at plan
 * distance s inward from the pocket wall, over the
 * recorded contour passes on the concave arc centre
 * locus (centre inset R-(R-rb)cos(phi) from the wall,
 * centre z floorZ+R-(R-rb)sin(phi)). Infinity where
 * no pass reaches. Design surface for s<=R is
 * floorZ+R-sqrt(R^2-(R-s)^2); the envelope sits
 * scallop-high above it in-band and forms the groove
 * surface over the flat floor for s>R. One rule for
 * sim intended-floor and void — never forked. */
export function pocketFloorBallEnvelopeMm(
  sMm: number,
  radiusMm: number,
  ballDiaMm: number,
  passes: number,
  floorZMm: number,
): number {
  const rb = ballDiaMm / 2;
  if (
    !Number.isFinite(sMm) || sMm < 0 ||
    !Number.isFinite(radiusMm) || radiusMm <= 0 ||
    !Number.isFinite(rb) || rb <= 0 || rb > radiusMm + 1e-9 ||
    !Number.isInteger(passes) || passes < 1 ||
    !Number.isFinite(floorZMm)
  ) return Infinity;
  let best = Infinity;
  for (let i = 0; i < passes; i++) {
    const phi = passes === 1 ? Math.PI / 4 : (i / (passes - 1)) * (Math.PI / 2);
    const dc = radiusMm - (radiusMm - rb) * Math.cos(phi);
    const ds = sMm - dc;
    if (Math.abs(ds) >= rb) continue;
    const zc = floorZMm + radiusMm - (radiusMm - rb) * Math.sin(phi);
    const z = zc - Math.sqrt(rb * rb - ds * ds);
    if (z < best) best = z;
  }
  return best;
}

/** Roundover radius-bit placement (v428radiusbitroute):
 * one contour pass of a recorded form bit (form radius
 * Rb, major dia D, minor radius D/2-Rb) against a
 * measured roundover radius R. The bit arc centre sits
 * at (axisOffset - D/2, tipDepth below the edge face)
 * in (s outside contour, depth) coordinates; the
 * design arc centre is (0, R). Placement shifts the
 * bit centre out+up by `shiftMm` per axis so a
 * within-tolerance bit never gouges: Rb <= R needs
 * shift >= R-Rb (endpoint tangents exact, mid-arc
 * residual (sqrt2-1)(R-Rb)); Rb > R shifts in/down by
 * (Rb-R)/sqrt2 (mid-arc exact, endpoint residual
 * (1-1/sqrt2)(Rb-R)). Exact match: axis offset D/2,
 * tip R below the face, arc coincident. reachMm is
 * the groove reach from the contour (axis offset +
 * major radius). Null on unusable geometry (dia must
 * exceed 2*Rb). One rule for classifier, estimator,
 * generator and sim — never forked. */
export function roundoverRadiusBitPlacement(
  radiusMm: number,
  bitRadiusMm: number,
  bitDiaMm: number,
): {
  axisOffsetMm: number;
  tipDepthMm: number;
  shiftMm: number;
  reachMm: number;
  minorRadiusMm: number;
} | null {
  if (
    !Number.isFinite(radiusMm) || radiusMm <= 0 ||
    !Number.isFinite(bitRadiusMm) || bitRadiusMm <= 0 ||
    !Number.isFinite(bitDiaMm) || bitDiaMm <= 2 * bitRadiusMm
  ) return null;
  const diff = radiusMm - bitRadiusMm;
  const shiftMm = diff >= 0 ? diff : diff / Math.SQRT2;
  const axisOffsetMm = bitDiaMm / 2 + shiftMm;
  return {
    axisOffsetMm,
    tipDepthMm: radiusMm - shiftMm,
    shiftMm,
    reachMm: axisOffsetMm + bitDiaMm / 2,
    minorRadiusMm: bitDiaMm / 2 - bitRadiusMm,
  };
}

/** Roundover radius-bit envelope (v428radiusbitroute):
 * lowest form-tool surface at plan distance s outside
 * the edge contour over the single placed pass, capped
 * at zTop. Infinity where the pass does not reach.
 * In-band (s <= R) this is the cut surface the sim
 * checks against the design arc (residual >= 0 by the
 * placement rule); beyond the wall it is the groove /
 * ledge removal surface. One rule for sim intended
 * floor and void — never forked. */
export function roundoverRadiusBitEnvelopeMm(
  sMm: number,
  radiusMm: number,
  bitRadiusMm: number,
  bitDiaMm: number,
  zTopMm: number,
): number {
  const place = roundoverRadiusBitPlacement(radiusMm, bitRadiusMm, bitDiaMm);
  if (!place || !Number.isFinite(sMm) || sMm < 0 || !Number.isFinite(zTopMm)) {
    return Infinity;
  }
  const rMax = bitDiaMm / 2;
  const r = Math.abs(place.axisOffsetMm - sMm);
  if (r > rMax) return Infinity;
  const h = r <= place.minorRadiusMm
    ? 0
    : Math.sqrt(Math.max(0, bitRadiusMm * bitRadiusMm - (rMax - r) * (rMax - r)));
  return Math.min(zTopMm, zTopMm - place.tipDepthMm + h);
}

/** Groove reach from the edge contour for a roundover
 * record (either route): ball R + ball dia; radius-bit
 * placement reach. Null on a hostile record. Shared by
 * generator neighbour/clamp, side-B synthesis and tab
 * caps so the reach rule is never forked. */
export function roundoverGrooveReachMm(rec: {
  radius_mm?: unknown;
  ball_dia_mm?: unknown;
  edge?: unknown;
  route?: unknown;
  radius_bit?: { radius_mm?: unknown; dia_mm?: unknown } | null;
} | null | undefined): number | null {
  if (!rec || typeof rec.radius_mm !== "number" || !Number.isFinite(rec.radius_mm)) {
    return null;
  }
  if (rec.route === "radius-bit") {
    const rb = rec.radius_bit;
    if (!rb || typeof rb.radius_mm !== "number" || typeof rb.dia_mm !== "number") {
      return null;
    }
    return roundoverRadiusBitPlacement(rec.radius_mm, rb.radius_mm, rb.dia_mm)
      ?.reachMm ?? null;
  }
  if (typeof rec.ball_dia_mm !== "number" || !Number.isFinite(rec.ball_dia_mm)) {
    return null;
  }
  // Pocket floor / island-base fillet
  // (v428pocketfloorfillet, v428islandbasefillet): the
  // contour is the pocket/island wall; the ball reaches
  // R+rb from it (floor-tangent pass centre offset R,
  // ball surface rb further), not R+dia.
  if (rec.edge === "pocket_floor" || rec.edge === "island_base") {
    return rec.radius_mm + rec.ball_dia_mm / 2;
  }
  return rec.radius_mm + rec.ball_dia_mm;
}

/** Tip depth below the edge face for a roundover
 * record (either route): ball R + ball radius;
 * radius-bit placement tip depth. Null hostile. */
export function roundoverTipDepthMm(rec: {
  radius_mm?: unknown;
  ball_dia_mm?: unknown;
  edge?: unknown;
  route?: unknown;
  radius_bit?: { radius_mm?: unknown; dia_mm?: unknown } | null;
} | null | undefined): number | null {
  if (!rec || typeof rec.radius_mm !== "number" || !Number.isFinite(rec.radius_mm)) {
    return null;
  }
  if (rec.route === "radius-bit") {
    const rb = rec.radius_bit;
    if (!rb || typeof rb.radius_mm !== "number" || typeof rb.dia_mm !== "number") {
      return null;
    }
    return roundoverRadiusBitPlacement(rec.radius_mm, rb.radius_mm, rb.dia_mm)
      ?.tipDepthMm ?? null;
  }
  if (typeof rec.ball_dia_mm !== "number" || !Number.isFinite(rec.ball_dia_mm)) {
    return null;
  }
  // Pocket floor / island-base fillet: tip depth below
  // the arc-centre reference plane (floor+R, the layer
  // z_top) is R — the tip reaches the floor exactly,
  // never below.
  if (rec.edge === "pocket_floor" || rec.edge === "island_base") return rec.radius_mm;
  return rec.radius_mm + rec.ball_dia_mm / 2;
}

/** One rib/boss island inside a pocket (V4.24 slice 8): the
 * V3 per-island record shape (step_to_vcarve.py, finding-6
 * (i)). `bbox_mm` locates the island for the ring-clip test;
 * `start_mm` + `outward_mm` locate the island contour's entry
 * (the generator offsets the contour from the start along the
 * outward normal by toolR + allowance). Consumers validate
 * the refutable consistencies (v426bogusislandfields): perim
 * at least 2*max(bbox span), start within the sampled bbox
 * plus its sampling slack, outward unit — an inconsistent
 * stored/hand-written record prices no island contour. A
 * perim above the bound is unrefutable and trusted
 * (v426perimtoolarge decision pin: a comb island's perim is
 * unbounded in a fixed bbox as its teeth thin, so no
 * bbox-derived cap separates legit from hostile; the
 * absolute 1e6 plausible-perim cap is the only upper
 * bound, wired at every consumer). */
export interface IslandRecord {
  perim_mm: number;
  bbox_mm: [number, number, number, number];
  start_mm: [number, number];
  outward_mm: [number, number];
  /** True island-to-wall gap (mm, v426notchgap): the minimum
   * distance from the island boundary to the pocket outline,
   * exact (V4.26 notchwallgapexact; old records floored
   * 3 dp price as recorded). The bbox side gap overstates it at a
   * reentrant wall (L-notch: bbox gap 14, true gap 6), so a
   * min_width folded from the bbox alone admits a finish tool
   * whose outermost ring the generator clips by the island
   * (finish_clipped_by_island, ring-island gap < toolR - 0.01,
   * i.e. true gap < dia - 0.01) — a priced finish that never
   * flies. The classifier emits it and folds it into
   * min_width; the planner reads it directly so a stored layer
   * whose min_width predates the fold still cannot select a
   * won't-fly finish. Absent means the layer predates the
   * field: the planner then reads the island bbox side gap
   * as the clip bound (the true gap never exceeds it), so a
   * narrow bbox gap with a stale min_width still cannot
   * select the clipped finish, while a wide one selects as
   * today — never invented (v426absentwallgapplanner).
   * Consumers validate it against the bbox side
   * gap, which the true gap never exceeds: an overstated
   * (bogus hand-written) value is clamped/refused, while an
   * understated one is unrefutable from stored fields and
   * trusted as emitted (v426boguswallgap). On a merged
   * multi-loop layer the clamp bound is the proven host
   * ring's bbox side gap — attributed loop_index, or unique
   * ring-bbox containment when loop_index is absent
   * (v426boguswiderecorded); ambiguous candidates clamp to
   * the largest candidate gap and refuse, and no host proof
   * invents nothing. */
  wall_gap_mm?: number;
  /** Island reach from the wall (mm, v426islandthickness-
   * field): the farthest island-REGION point's distance to
   * the pocket outline — gap + thickness along the deepest
   * reach, interior included (an island filling the pocket
   * at gap 0.004 has boundary reach 0.004 but region reach
   * ~30). Sampled lower bound floored to 3 dp, threshold-
   * exact at 0.01: reach < 0.01 is a proven hairline (the
   * finish ring passes behind it and flies — generator
   * measured reach < 0.01 flies, reach >= 0.01 clips), so
   * the estimator prices it and the planner admits its
   * finish and the classifier does not fold its gap into
   * min_width; reach >= 0.01 is proven thick, so the
   * guarded clip proof and the planner refusal stand at
   * gap <= 0.01 (the hairline bound's over-price closes).
   * Absent means the layer predates the field or the reach
   * sat within measurement tolerance of 0.01: consumers
   * price/refuse as today, never invented. Consumers
   * validate it: reach is a max where wall_gap_mm is a
   * min, so reach < wall_gap_mm is inconsistent, and reach
   * past gap + island bbox diagonal is geometrically
   * impossible — either earns no signal (bogus hand-written
   * values price/refuse as today). */
  wall_reach_mm?: number;
  /** Proving face for wall_gap_mm (v426wallgapface): the
   * outer-boundary segment [x1, y1, x2, y2] attaining
   * the true gap, exact (V4.26 notchwallgapexact).
   * wall_gap_mm alone names no proving
   * side, so the finish estimator's step-edge guard priced
   * whenever a qualifying deeper/profile sibling reached
   * within a diameter of the island — even on the far side
   * of the island from the narrow channel, where its step
   * edge cannot rescue the clipped ring (wallgapphantom
   * §4.1: east/south/west deeper pockets flown 0, est
   * 28.598). With the face, only a sibling whose bbox comes
   * within step tolerance of that segment can be sharing
   * it, so only that sibling guards the zero. An
   * arc/circle/poly proving wall (wallgapface §4.2,
   * v426arcwallface) carries the tangent segment at the
   * proving point instead — the boundary point attaining
   * the gap, 2 mm long — which the same guard reads
   * identically: only a sibling whose bbox reaches that
   * segment can share the boundary there. Absent means the
   * layer predates the field or no wall attains the gap to
   * tolerance: the estimator prices as today, never
   * invented. */
  wall_gap_face_mm?: [number, number, number, number];
  /** Attaining interval for wall_gap_mm on its proving face
   * (v426arcclipinterval, facesharingexact §4.3): [t0, t1,
   * trim0, trim1]. t0..t1 is the largest contiguous interval,
   * in mm along wall_gap_face_mm from its first endpoint, of
   * island boundary points attaining the gap (perpendicular
   * foot on the face). trim0/trim1 bound the ring-segment
   * trims at the face ends, per tool radius, over the
   * adjacent segment's ring offset in [0, toolR] and the
   * relevant tool radii toolR <= wall_gap_mm + 0.01 (0 at a
   * reentrant line end or a tangent convex arc neighbour of
   * radius >= wall_gap_mm + 0.01, 1 at a right-angle convex
   * line end, tan(turn/2) * (1 - R / (wall_gap_mm + 0.01))
   * at a tangent convex arc of radius R below that). A
   * face-sharing deeper sibling's step ring rides the wall
   * only on the shared interval shortened by toolR at each
   * end (step_overcutOffsets); attaining island past that
   * shortened interval still meets the uniform ring tail
   * and clips (L-notch island [14,18,54,38]: attaining
   * t 0..30 on the 44 mm face, shortened step t 3.175..
   * 40.825, generator flies 0, face-only est priced
   * 28.598; the shorter island [14,18,38,38] attains
   * t 6..30, inside the shortened interval, and flies).
   * 
   * and clips (rounded rect R10, island [11,58,59,64],
   * attaining t 1..49 on the 50 mm top face, shortened step
   * t 3.175..46.825, generator flies 0, face-only est priced
   * 26.655; the narrower island [15,58,55,64] attains
   * t 5..45 and flies 46). Emitted only with the face and
   * at least one tangent convex arc neighbour (the
   * line-neighbour form is v426facesharingexact's, stacked
   * before this); an arc/circle proving wall carries no
   * interval — a whole-arc step edge can rescue it (R15
   * annular flies 10) and stored fields cannot rule that
   * out. Absent means the layer predates the field: the
   * estimator prices as today, never invented. */
  wall_gap_clip_mm?: [number, number, number, number];
  /** Proving arc for wall_gap_mm (v426arcsweepextent):
   * [cx, cy, r, a0Deg, sweepDeg], the arc/circle outer
   * segment attaining the gap when no line face does (the
   * wall_gap_face_mm is then the tangent segment at the
   * proving point, v426arcwallface), exact (V4.26
   * wallgapcompanions), a0 in [0, 360),
   * sweep in (0, 360] (360 a full circle). The tangent face
   * alone cannot tell a deeper sibling sharing the whole
   * arc — the only share that can overcut, arcs being
   * whole-or-never in stepOvercutOffsets (annular R15
   * flies 10) — from one covering only the proving point
   * (east strip / sector flies 0 clipped, est priced the
   * phantom): both bboxes reach the tangent segment. With
   * the arc's sweep/extent the estimator can prove the
   * partial share: arc points outside every qualifying
   * sibling bbox cannot lie on a deeper boundary, so the
   * arc never overcuts and the uniform ring clips. A
   * sibling covering the whole arc still prices — its
   * extent and boundary representation are not stored
   * (R30 annular chords at 5 degrees sag 0.029 past the
   * 0.02 boundary tolerance and fly 0, while a fine-poly
   * annular sibling flies 10; the bboxes are identical).
   * Emitted only with the tangent face on an arc/circle
   * proving wall whose proving point sits at least 1 mm
   * of arc from the segment ends; absent means the layer
   * predates the field or the proving wall is a line/poly:
   * the estimator prices as today, never invented. */
  wall_gap_arc_mm?: [number, number, number, number, number];
  /** Reach witness for a thick island at a hairline gap
   * (v426reachfaceproof): [px, py, fx1, fy1, fx2, fy2] — an
   * island-REGION point P at distance >= 0.01 from the outer
   * wall line segment F nearest it, exact (V4.26
   * wallgapcompanions). Emitted only when
   * wall_gap_mm <= 0.01, the band where the hairline bound
   * (v426hairlinisland) prices every island as flown because
   * thickness was not recorded: the thick touching island
   * over-priced 23.269 even with a qualifying deeper sibling
   * whose step ring cannot rescue it (generator clips 0,
   * islandthicknessfield §4.1). With P and its proving face
   * recorded, the estimator proves the clip for every
   * step-ring offset in [0, toolR] on every wall segment —
   * no sibling guard, no known sibling set. A hairline
   * island (region reach < 0.01, C strip included) emits
   * nothing and prices as today; an arc/circle/poly proving
   * wall emits nothing (no line face) and prices as today.
   * Absent means the layer predates the field: the estimator
   * prices as today, never invented. Disjoint from
   * wall_reach_mm (v426islandthicknessfield): a recorded
   * hairline reach contradicts a witness and wins. */
  reach_witness_mm?: [number, number, number, number, number, number];
  /** Curved proving-wall reach witness
   * (v426curvedprovingwall): beside a recorded wall_gap_mm
   * in [0.001, 0.01] at an arc/circle/poly proving wall
   * (no line face attains the gap), an island-region point
   * P whose reach from the proving wall is >= 0.01 proves
   * the island is not a hairline sliver, so the finish
   * clips for every step-ring offset and the estimator's
   * hairline bound lifts with no sibling guard. Arc/circle
   * form [px, py, cx, cy, r]: radial reach
   * | |P - C| - r | >= 0.01, P's radial projection within
   * the recorded tangent face (wall_gap_face_mm) — radial,
   * never tangent-line distance, which overstates reach on
   * a concave wall (a hairline crescent point 1 mm along
   * an R30 wall sits 0.0217 from the tangent line but
   * 0.005 from the wall). Poly form
   * [px, py, ex1, ey1, ex2, ey2]: reach from the proving
   * poly edge, projection inside it and within the tangent
   * face. Never emitted at recorded gap 0: exact
   * circle-circle tangency flies (the tangent inner wire
   * is not clipped), so gap 0 prices as today. Disjoint
   * from the line-face reach witness: a line proving wall
   * emits nothing here. Absent means the layer predates
   * the field: the estimator prices as today, never
   * invented. */
  curved_reach_witness_mm?: number[];
  /** Second channel (v426secondchannelrecord,
   * stepcornerchannel §4.1/§4.2/§4.5): the narrowest outer
   * line face that is not the proving face and not collinear
   * with it — wall_gap2_mm (sampled segment distance, exact
   * V4.26 notchwallgapexact),
   * wall_gap2_face_mm (the segment), wall_gap2_clip_mm (its
   * attaining interval + trims, the wall_gap_clip_mm form).
   * A second sub-dia channel clips while a sibling step edge
   * rescues the proving channel (partial-share south sibling
   * at gaps 6/6 flies 0 vs full-share 38 with an identical
   * first record; non-rect notch west channel flies 0 vs
   * legit west-gap-10 twin 48, identical first record), and
   * the single-face record could not name it. The estimator
   * runs the same channel proof on the second channel.
   * Absent means the layer predates the fields or the host
   * has no second line face: the estimator prices as today,
   * never invented. */
  wall_gap2_mm?: number;
  wall_gap2_face_mm?: [number, number, number, number];
  wall_gap2_clip_mm?: [number, number, number, number];
  /** Third channel (v426thirdchannel, secondchannelrecord
   * §4.1): the narrowest outer line face that is neither the
   * proving face nor the second channel (wall_gap2_*,
   * v426secondchannelrecord) and not collinear with either —
   * wall_gap3_mm (sampled segment distance, exact V4.26
   * notchwallgapexact), wall_gap3_face_mm, wall_gap3_clip_mm
   * (its attaining interval + trims, the wall_gap_clip_mm
   * form). A third sub-dia channel clips while sibling step
   * edges rescue both recorded channels (notch host east 6 /
   * south 6 rescued, west tab 6.2 to the notch face flies 0
   * vs legit third-gap-10 twin 50, identical first record),
   * and the two-face record could not name it. The estimator
   * runs the same channel proof on the third channel. Absent
   * means the layer predates the fields or the host has no
   * third line face: the estimator prices as today, never
   * invented. */
  wall_gap3_mm?: number;
  wall_gap3_face_mm?: [number, number, number, number];
  wall_gap3_clip_mm?: [number, number, number, number];
  /** Island-to-loop attribution (v426loopislandattr): the
   * index into the layer est's `loop_rings` of the outer
   * loop containing this island, in classifier order. The
   * generator skips an island-clipped loop whole and flies
   * the merged layer's other loops, so the finish estimator
   * can only subtract the clipped loop's share when it knows
   * which loop each island belongs to (finishclipprice
   * §4.2: multi-loop over-price 18.694 minimal). Absent
   * means the layer predates the field: the estimator
   * prices as today, never invented — except host
   * inference by strict ring-bbox containment (every ring
   * bbox present, island inside exactly one, not
   * child-hosted): wall_gap_mm absent/invalid
   * (v426islandhostinfer, planner/estimator read that
   * host's bbox gap), or recorded > 0.01 and consistent
   * with that host (v426recordedgapinfer, both consumers
   * resolve it as attributed); or a child-hosted island
   * whose recorded gap is consistent with a unique
   * smallest child host (v426childhostattrib). A bogus
   * present loop_index never infers.
   * Inference (v426islandhostinfer): with wall_gap_mm
   * also absent/invalid and every loop_rings bbox present,
   * an island inside exactly one ring bbox belongs to
   * that loop by containment, and the planner/estimator
   * read that host's bbox gap. A bogus present value and
   * a recorded wall_gap_mm never infer. One planner-only
   * exception (v426gapzeroasym): recorded wall_gap_mm in
   * [0, 0.01] with loop_index absent resolves the host by
   * unique ring-bbox containment for partial finish
   * admission, priced full as attributed gap 0. */
  loop_index?: number;
  /** Outward kink joins (v426kinkislandjoins, kinkfinish
   * §4.3): [delta, dMin, dMax] per convex kink junction on
   * the island outline, the contour_kink_joins_out form
   * (window edges rounded inward). The island contour's
   * exact factor F (contour_factor, v426islandsteiner-
   * concave) carries the sharp sum's kink excess
   * 2*tan(delta/2) - delta per junction; the flown join arc
   * is shorter by that excess once d is in the window, so
   * islandContourLen subtracts it before the 2*pi cap —
   * but only with contour_factor present and below the
   * cap: without F the cap-absorbed convex case (Steiner
   * exact) is indistinguishable from the reflex case, and
   * subtracting from Steiner would under-price the convex
   * island. Aggregate guard (v426islandkinkagg): charged
   * entries must be delta 0 or a plausible join term
   * (<= 1000), the charged excess sum <= 1000, and the
   * factor after the excess positive — otherwise Steiner
   * (600 x [0.524,0,9999] excess 7.397 > F 5.879).
   * Absent means no kink junction or the record
   * predates the field: price as today, never invented. */
  kink_joins_out?: [number, number, number][];
  /** Exact outward-offset contour factor (v426islandsteiner-
   * concave): the generator flies offsetLoop(island, +d), whose
   * length is perim_mm + F*d — round joins at convex corners,
   * miter trim at concave, so F = 2*pi for a convex/tangent
   * island and less at concave corners (U-notch 5.425, plus
   * 4.566; the outerContourPerim form, capped at 2*pi). The
   * Steiner form perim + 2*pi*d over-priced every concave
   * island contour by (2*pi - F)*d per traversal. Absent means
   * the record predates the field: the estimator prices
   * Steiner as today, never invented. */
  contour_factor?: number;
  /** Smallest proven-null outward offset (mm,
   * v426islandsteinerconcave): a notch narrower than 2d makes
   * offsetLoop(island, +d) return null and the generator
   * skips the island contour whole (island_too_small) — the
   * estimator priced the full Steiner contour + entry as a
   * phantom. Bisected on offsetLoop itself (the collapse_mm
   * convention mirrored outward), rounded UP to 3 dp, 9999
   * when the offset never vanishes. The estimator prices no
   * contour/entry at d >= contour_max_mm. Absent means the
   * record predates the field: price as today. */
  /** Island contour vanish offset (v426islandconcavepolyvanish,
   * poly form; v426islandsteinerconcave emits the same field
   * for line/arc islands on stack): the smallest outward
   * offset proven null — offsetLoop(island, +d) vanishes
   * at/above it and the generator skips the contour whole
   * (island_too_small), so the estimator prices no contour
   * or entry at d >= contour_max_mm. Ceil 3 dp, 9999
   * never-vanishes (the collapse_mm convention). For a poly
   * (spline) island the bisection runs on the DXF chord loop
   * the generator actually flies — the threshold is
   * densification-driven (mixed U notch20: 3.586, not the
   * geometric 10), so no geometric bound substitutes.
   * Absent means the layer predates the field (or, on this
   * base, the island carries no poly seg): the estimator
   * prices as today, never invented. */
  contour_max_mm?: number;
  /** Shared-step record (v426sharedsteprecord +
   * v426profilesteprecord): proven (segment, extent)
   * pairs for the proving face — each [x1, y1, x2, y2,
   * extent_mm, other_gap_mm] is a sub-segment of
   * wall_gap_face_mm shared with a deeper removal region
   * (deeper pocket, through-cut profile slot, or filleted
   * deeper pocket measured on its expanded wall outline),
   * the minimum extent of that region beyond the segment
   * (the F13 overcut depth cap, conservative), and the
   * island's gap to every other outer segment. Several
   * pairs at different insets: a triangle sibling's
   * extent grows away from the shared segment's ends, a
   * rect sibling's span is the constraint — no single
   * pair serves every finish diameter. The planner admits
   * a finish the recorded wall_gap_mm clips only when a
   * pair proves the step ring flies it (extent at least
   * dia - 0.01 - gap, attaining interval inside the
   * segment shortened by the tail-clear margin, other_gap
   * clear of the dia) and a qualifying deeper/profile
   * sibling is present containing the segment. Bbox
   * records alone cannot prove it (pentagon sibling, same
   * bbox, point-touching the wall, flies 0). Absent means
   * the layer predates the field or no region shares the
   * face: the planner refuses as today, never invented.
   * Arc/tangent proving faces emit nothing (clip-less
   * tangent face, no attaining interval). */
  shared_step_mm?: [number, number, number, number, number, number][];
 /** Mixed right-angle segment lengths (mm,
   * v426islandshortseg, shortsegmentrecord §4.4): line
   * segments between a concave and a convex corner on the
   * island outline. At outward offset d > R the flown
   * contour carries a plain (2-pi/2)*d excursion per such
   * segment over perim + contour_factor*d (band
   * R >= d-0.05: 2*(d-R)); islandContourLen adds it only
   * with contour_factor present. Emitted only when
   * non-empty; absent means no mixed segment or the record
   * predates the field: price as today, never invented. */
  short_segments?: number[];
  /** Shallow rectangular excursions on the island outline
   * (v426islandchannelrecord, nonrecttrimrecord §4.5):
   * [width_mm, height_mm] per rectangular notch OR tab
   * (three line segs, straight mouth neighbours) whose
   * height is within tool reach. The island contour factor
   * cannot see the shallow trim: at d > height the flown
   * offsetLoop(island, +d) exceeds perim + F*d by
   * (4-pi)*d per excursion (w20 h1: +2.725 mm at
   * d 3.175, notch and tab alike) — the trimrecord
   * shallow form, transferred to the island consumer.
   * A deep channel needs no record here: below the mouth
   * pinch the factor is exact and at/above it
   * contour_max_mm already prices the skipped contour.
   * Absent means no shallow excursion or the record
   * predates the field: price the factor as today. */
  contour_shallow_excursions?: [number, number][];
  /** Forming intervals above the first proven null
   * (v426polyislandbands poly chord path; v426pinchbandrecord
   * emits the same field for line/arc islands on stack):
   * offsetLoop null-ness is non-monotone for coarse/mixed
   * poly outlines — form bands hide above contour_max_mm
   * (w2 V + spline edge: max 1.400, band [1.40,1.50]), so a
   * plan offset inside a band forms whatever the single
   * value says. Emitted only when form-after-null is
   * detected (loopFormBandsMm, <=32 intervals, edges
   * rounded outward); absent means monotone, never-vanish,
   * past the chord-seg cost cap, or a record predating the
   * field: price as today, never invented. Bands only ever
   * charge: null gaps between bands are sampled null, not
   * proven null, so no skip is taken on band evidence. */
  contour_bands_mm?: [number, number][];
  /** Island outline for the ring clip (v426discclipisland-
   * shape, islandchordprice §4.1): the island's own segment
   * stream in OutlineSegRecord tuple form, emitted only
   * when the record proves neither circle nor rectangle
   * (those shapes the estimator already clips shape-true
   * or disc-exact) and the stream is small (<= 32 segs,
   * poly <= 128 pts). Without it estPocketIsland's circular
   * ring clip models every island as a disc of radius
   * bbox-width/2: a 40x16 slit island in a circular R50
   * outer priced 85.561 against 129.081 flown (EM6.35,
   * -43.520) because the disc blocks rings the slit never
   * touches, and slit/bay-disc records with one bbox price
   * identically — no stored field separates them. With the
   * outline the clip prices kept arcs against the island
   * keep zone (distance to outline >= wallOff - 0.01, the
   * generator's islandKeep). Absolute XY: layout translation
   * shifts it with the island (v426outline3dpexact — it
   * previously spread in local frame beside the sheet-frame
   * bbox, so the bbox-agreement check rejected it and the
   * disc model priced on every placed plan). Absent means
   * the layer predates the field or the shape is proven:
   * the disc model prices as today, never invented. Consumers
   * validate finiteness, bbox agreement and perimeter
   * agreement; a malformed outline falls back to the disc
   * byte-identically. */
  clip_outline?: OutlineSegRecord[];
}

/** One child pocket outline nested inside an island (V4.24
 * slice 8): the generator cuts its rings as a second ring set
 * in the parent pocket's layer. `shrink` is the child's loop
 * shrink (the ring-length factor); `start_mm` is the child's
 * first vertex, which its ring starts derive from.
 * `collapse_mm` (v426steinerchild) is the largest wall offset
 * at which the child outline still forms a ring — the
 * loop_rings collapse convention (bisection, rounded UP to
 * 3 dp, 9999 when it never collapses). Absent means the record
 * predates the field: the estimator prices as before, never
 * invented. `notches` (v426fillednotchchild) are the child
 * outline's own narrow-slot notches (pocketNotches, the
 * loop_rings record's shape): the generator fills a notch
 * narrower than the tool before offsetting, so a ring can
 * form on the filled outline where the raw outline's
 * collapse_mm <= wall offset — a collapse-based skip without
 * the notch data under-prices that child to zero. Emitted
 * only when non-empty; absent means no notches or a record
 * predating the field, priced as before.
 * `hairpin_factor` / `hairpin_dmin_mm` (v426hairpinsteiner,
 * steinerchild §4.1): a forming hairpin child's wall contour
 * is the generator's untrimmed offsetLoop length
 * perimeter - hairpin_factor * toolR once toolR reaches
 * hairpin_dmin_mm — past that radius the hairpin tip's far
 * miter falls outside the offsetter's join tolerance and the
 * join becomes an arc excursion up the spike, so the Steiner
 * fallback (perimeter - 2*pi*toolR) under-prices it (spike-
 * body contour 104.88 vs Steiner 87.852). The factor is
 * signed (a two-spike child reads -6.198: its contour is
 * LONGER than its perimeter). Emitted only when a hairpin
 * junction flips within plan tool radii; absent means no
 * hairpin (or a record predating the field) and the estimator
 * prices the linear/Steiner form as before.
 * `signed_shrink` (v426concavefilletednotch,
 * hairpinfilletedtip §4.1): the effective shrink factor of a
 * child outline carrying a concave tangent arc (a filleted
 * notch / stadium slot bottom) — the signed miter sum with
 * each concave arc at its sweep theta instead of the miter
 * term 2*tan(theta/2). loopShrink's absolute value is not
 * that baseline: a tri notch reads signed -48.131, so the
 * record's shrink 48.131 prices a contour that vanishes
 * into the Steiner fallback (86.220 vs flown 78.250 at
 * toolR 3.175, and 29.762 vs flown 92.210 at toolR 1.5875),
 * while the concave arc itself grows as (r + d)*|theta| and
 * never vanishes, so perimeter - signed_shrink*toolR is the
 * flown contour at every forming radius. Emitted only when
 * a concave tangent arc makes the factor differ from the
 * record's shrink; absent means no such arc (or a record
 * predating the field) and the estimator prices the
 * linear/Steiner form as before.
 * `tip_arcs` (v426hairpinfilletedtip, hairpinsteiner §4.2):
 * the child's signed tangent arcs as [sweep_rad, radius_mm]
 * pairs (convex sweep positive, concave negative). A filleted
 * hairpin tip spreads its ~pi turn over the arc, so no sharp
 * junction exists for a hairpin factor to read, and the miter
 * shrink (2*tan(theta/2) per arc run) under-prices the flown
 * wall contour by (2*tan(theta/2) - theta) * min(toolR, r)
 * per convex arc — the arc shrinks by its sweep while it
 * survives (toolR < r) and its neighbours miter at the virtual
 * sharp corner once it vanishes, the add-back capped at r. A
 * concave tangent arc (filleted inner corner) is the mirror:
 * the linear form over-prices by the same signed term at
 * toolR, uncapped (the arc grows, never vanishes). Emitted
 * only for tangent arcs with |sweep| in (0, pi); absent means
 * no such arc (or a record predating the field) and the
 * estimator prices the linear/Steiner form as before.
 * `kink_base` / `kink_arcs` (v426kinkedjunctiondetour,
 * concavefilletednotch §4.2 + hairpinfilletedtip §4.2): a
 * child outline with a KINKED arc junction (a neighbour line
 * meeting an arc non-tangentially — a scallop mouth, a kinked
 * concave notch arc, a kinked filleted tip) flies neither the
 * linear shrink contour nor the tangent-arc forms: the offset
 * line meets the offset arc at a shifted angle (intersect
 * regime), the neighbour lines trim the arc before it vanishes
 * (trim regime), the join detours around the vertex when the
 * offset line misses the offset arc, and past the arc radius
 * the neighbour lines miter at their virtual corner (vanish
 * regime, a constant extension past r). `kink_base` is the
 * contour factor sharp + sum(theta - tan(dIn/2) - tan(dOut/2))
 * over the outline's arcs; `kink_arcs` is one
 * [theta, r, dIn, dOut, lenIn, lenOut] tuple per arc (signed
 * sweep and junction turns in radians, winding-normalised;
 * neighbour line lengths in mm), from which estFinish prices
 * perimeter - kink_base*toolR plus the per-arc regime
 * correction exactly. Emitted only when a kinked arc junction
 * is present and every arc is line-neighboured; absent means
 * no kinked junction (or a record predating the field) and
 * the estimator prices as before. Hairpin precedence stands. */
export interface ChildOuterRecord {
  bbox_mm: [number, number, number, number];
  perimeter_mm: number;
  shrink: number;
  start_mm: [number, number];
  collapse_mm?: number;
  /** Forming intervals above the first proven null
   * (v426polypocketbands poly form; v426pinchbandrecord
   * emits the same field for geom outlines on stack):
   * offsetLoop null-ness is non-monotone on pinched chord
   * loops, so a ring can form at a wall offset above
   * collapse_mm inside one of these [lo, hi] intervals —
   * a collapse skip must not skip there. Bands never create
   * a skip (null gaps are sampled null, not proven).
   * Emitted only when detected; absent means monotone or a
   * record predating the field, priced as before. */
  collapse_bands_mm?: [number, number][];
  /** The child outline's own narrow-slot notches
   * (pocketNotches, the loop_rings shape): the generator
   * fills a notch narrower than the tool before offsetting,
   * so its rings form as ledge-clipped runs where the raw
   * outline's collapse_mm is at/below the wall offset.
   * Emitted only when non-empty (v426fillednotchchild);
   * absent means no notches or a record predating the field,
   * priced as before, never invented. */
  notches?: PocketNotch[];
  /** Filled-outline tangent arcs (v426filledtipaddback):
   * [signed sweep rad, radius mm] per tangent arc of the
   * outline with every candidate notch spliced to its mouth
   * (the filled geometry, not the raw outline's arcs — an arc
   * adjacent to a notch mouth is kinked there and no field is
   * emitted). The filled consumers (child finish contour,
   * island child rings) add (2*tan(theta/2) - theta) *
   * min(d, r) per convex arc (theta > 0) and the same term at
   * d uncapped per concave arc (theta < 0, the arc grows) to
   * the linear filled-perimeter baseline. Emitted only when
   * non-empty and the filled miter sum is the record's shrink;
   * absent/hostile prices as before, never invented. */
  filled_tip_arcs?: [number, number][];
  /** Filled-loop trim knots (v426filledtrimknots): one record
   * per filled set, knots measured on that set's filled
   * outline — the filled child contour prices the record
   * whose set the tool fills, never raw-outline knots (the
   * raw contour still carries the slot). Emitted only when a
   * filled set's contour deviates from linear; absent means
   * linear filled / no notches / old record. */
  filled_trim_events?: FilledTrimRecord[];
  /** The child outline's slit-capable narrowest width
   * (v426nonrectslitwidth, pocketslitguard §4.2): the
   * narrowest passage (bbox min side folded with the
   * parallel-wall gap), emitted ONLY when the outline
   * is slit-capable — its collapse_mm exceeds width/2
   * by the offsetter slit tolerance (parallel-wall
   * forms read width/2+0.025 and fly a slit lobe at
   * width just under the tool diameter; a stadium/disc
   * reads width/2 exactly, flies nothing there, and
   * carries no field). The estimator's collapse proofs
   * read it as corroboration: a hand/inconsistent
   * collapse_mm in the guard band (wallOff-0.01,
   * wallOff] with min_width in (2*wallOff-0.021,
   * 2*wallOff) stands instead of over-zeroing the
   * flown slit. Absent means not slit-capable or a
   * record predating the field, priced as before. */
  min_width_mm?: number;
  /** Mixed sharp/fillet tangential exact-window record
   * (v426tangmixexactwindow): incircle radius, inset-area
   * coefficient S = sum tan(gap/2), and perim/(2r), emitted
   * only on a mixed tangential outline (lines tangent to
   * one incircle, vertices sharp or fillet arcs tangent to
   * neighbouring lines, at least one of each). The
   * estimator drops the loop when S*(r-wallOff)^2 < 1e-6
   * with collapse in the producer band — the generator
   * flies no ring at the exact inradius. Absent otherwise. */
  tangmix_inradius_mm?: number;
  tangmix_coeff?: number;
  tangmix_perim_coeff?: number;
  hairpin_factor?: number;
  hairpin_dmin_mm?: number;
  /** Signed shrink baseline F (v426concavefilletednotch,
   * DONE awaiting cohort merge — not emitted on this base):
   * the signed miter sum with each concave tangent arc at its
   * sweep theta instead of 2*tan(theta/2), so the flown
   * contour is perimeter - F*toolR where the plain signed sum
   * (and the record's abs shrink) is dragged negative by a
   * concave filleted notch. Emitted only when a concave
   * tangent arc is present and F in (0, 1000]. */
  signed_shrink?: number;
  /** Tangent-arc sweeps/radii [theta, r] (v426hairpinfilletedtip,
   * DONE awaiting cohort merge — not emitted on this base):
   * convex theta > 0 arcs add back (2*tan(theta/2)-theta) *
   * min(toolR, r) on the shrink baseline; concave theta < 0
   * entries price uncapped on the plain signed baseline.
   * Composition (v426notchfilletedtipgate): when BOTH fields
   * are present and valid, the baseline is signed_shrink and
   * only the convex entries add back — the concave entries are
   * already inside signed_shrink and must not price twice.
   * Absent/hostile either field prices as before. */
  tip_arcs?: [number, number][];
  /** Trim-event knots (v426trimregimepiecewise): see
   * LoopRingFit.trim_events. Emitted only when the child's
   * contour trims within priced offsets AND no hairpin
   * factor was emitted (the hairpin excursion is the flown
   * contour there, not the trimmed one). Absent means no
   * trim regime or a record predating the field: price
   * linear/Steiner as before, never invented. */
  trim_events?: [number, number, number][];
  kink_base?: number;
  kink_arcs?: [number, number, number, number, number, number][];
  /** Filled-outline kinked-arc record (v426filledkinkedarc,
   * filledtipaddback §4.2): when a notch fills, an arc tangent
   * to the slot side is kinked against the mouth line in the
   * filled outline, and the flown filled contour is not the
   * linear P_filled - shrink*d (mouth-adjacent r5 arc: flown
   * 132.429 vs linear 122.454 at d 3.175 — the offset mouth
   * line misses the offset arc and the generator detours
   * around the mouth vertex). The record prices the whole
   * filled contour at offset d as linear - base_delta*d +
   * per-arc regime corrections (intersect / detour / trim /
   * vanish-miter / vanish-detour) from `filled_kink_arcs`
   * ([theta, r, dIn, dOut, lenIn, lenOut] per arc of the
   * all-candidate-notches spliced outline, signed sweeps and
   * junction turns, winding-normalised; tangent and concave
   * arcs ride the same formula, so one kinked arc no longer
   * voids the other arcs' terms). `filled_kink_base_delta`
   * is the spliced outline's contour base minus the record's
   * shrink. `filled_kink_dmax_mm` is the filled outline's
   * collapse distance: the correction applies only at
   * d < dmax, where the filled ring forms. Emitted only when
   * a kinked arc junction exists on the spliced outline
   * (tangent-only filled outlines carry no record — the
   * filled-tip add-back form owns them); absent/hostile
   * prices the linear form as before. Distinct field names
   * from the raw-outline kink/tip records so stack
   * composition cannot cross-apply them: filled consumers
   * read these fields only, and only when every candidate
   * notch fills for the tool. */
  filled_kink_base_delta?: number;
  filled_kink_arcs?: [number, number, number, number, number, number][];
  filled_kink_dmax_mm?: number;
  /** The child outline's own segments (v426childoutlinecontain,
   * nonrectchildbbox §4.1): the proven outline model bbox
   * containment lacked — an island inside a non-rect child's
   * bbox corner but outside its outline child-hosted, leaving
   * the outer rings unclipped. Emitted only when the child is
   * neither proven-rect nor proven-circular from the stored
   * fields (those containments are already shape-true), so
   * rect/circular records stay byte-identical. The estimator
   * validates the outline against bbox_mm / perimeter_mm /
   * start_mm before reading it; absent or mismatched prices
   * the bbox/disc path byte-identical, never invented. Layout
   * translates it into sheet frame like outline_segs. */
  outline_segs?: OutlineSegRecord[];
  /** Collapse distance of the all-candidate filled outline
   * (every notch in `notches` spliced out), emitted only
   * alongside signed_shrink + notches (v426signedfilledruns,
   * signednotchouter §4.2): the filled outline is not its
   * bbox rectangle, so filledChildRuns' rect admission
   * refuses it and the island child set prices closed rings
   * at raw shrink — tri notch + filled slot incr 2.317 s
   * against flown runs 127.921 + 99.988 mm. The signed
   * factor prices each filled ring's length
   * (filled_perim - signed_shrink*d, slot corners cancel)
   * but not how many rings form: the raw collapse_mm is
   * the unfilled outline's pinch (4.000 there, filled
   * 8.226), and the bbox bound prices phantom rings past
   * the filled collapse. Absent means no such form (or a
   * record predating the field) and the estimator prices
   * as before, never invented. */
  filled_collapse_mm?: number;
  /** Collinear-split square width (= side)
   * (v426sqdiscsplit, sqdiscwindow §4.3): a true square
   * with exactly one collinear split vertex (5 pts,
   * lines/poly only), width 2*R*cos(pi/4) at 6 dp, emitted
   * only width<=25.4. In the degenerate window
   * (2*wallOff, 2*wallOff+0.00099] the generator flies
   * nothing (offset inset-area guard; measured no-fly width
   * excess 0.001000000 at every wall/rotation, between the
   * triangle and pentagon windows) while producer collapse
   * reads wallOff+0.026 and the hand form
   * collapse~=apothem, both above the wall offset — the
   * estimator drops it there with collapse in
   * (wallOff-0.01, wallOff+0.036]. Absent means not a
   * square / predating record: price as today. */
  sqdiscsplit_width_mm?: number;
  /** Multi-split square width (v426sqdiscmultisplit): >=2 collinear split vertices, same degenerate-window drop. */
  sqdiscmultisplit_width_mm?: number;
}

/** One through-cut wire (V4.24 Finding-6 start_mm port): the
 * V3 per-loop record shape (step_to_vcarve.py, finding-6) — one
 * record per through-cut wire, in wire order, extended across
 * wires on merge. `start_mm` is the wire's first vertex (V3's
 * `_loop_start_mm`), so the estimator prices the inter-loop
 * rapids at the real distances instead of the nominal 10 mm.
 * `min_width_mm` / `perimeter_mm` are the per-loop width and
 * perimeter (the layer's min_width is the narrowest loop only).
 * Emitted ONLY on through-cut layers. */
export interface ThroughCutLoopRecord {
  min_width_mm: number;
  perimeter_mm: number;
  start_mm: [number, number];
  /** Offset direction vector at the wire's start (V4.26
   * exitanchor): v = fac*bisector (loopOffsetDirMm), so the
   * generator's contour start is start_mm - wallOff*v, not
   * the raw design start. A direction — layout does not move
   * it. Absent on old estimates (E3 prices the raw start). */
  offset_mm?: [number, number];
  /** This wire's own shrink factor (v426loopshrinkrecord,
   * loopsminwidthpartial §4.2): the inward offset contour
   * is perimeter_mm - shrink*wallOff, the loop_rings value
   * for the same wire. A loops[]-only record (no
   * loop_rings) otherwise prices each contour with the
   * equal offset share, which is wrong when the loops'
   * shrink_i are unequal (35.4/8 + 209.949/2pi fly
   * contours 10/190, equal share 12.725/187.275). Absent
   * on old estimates (the equal share stands). */
  shrink?: number;
  /** Collinear-split square width (= side)
   * (v426sqdiscsplit, sqdiscwindow §4.3): a true square
   * with exactly one collinear split vertex (5 pts,
   * lines/poly only), width 2*R*cos(pi/4) at 6 dp, emitted
   * only width<=25.4. In the degenerate window
   * (2*wallOff, 2*wallOff+0.00099] the generator flies
   * nothing (offset inset-area guard; measured no-fly width
   * excess 0.001000000 at every wall/rotation, between the
   * triangle and pentagon windows) while producer collapse
   * reads wallOff+0.026 and the hand form
   * collapse~=apothem, both above the wall offset — the
   * estimator drops it there with collapse in
   * (wallOff-0.01, wallOff+0.036]. Absent means not a
   * square / predating record: price as today. */
  sqdiscsplit_width_mm?: number;
  /** Multi-split square width (v426sqdiscmultisplit): >=2 collinear split vertices, same degenerate-window drop. */
  sqdiscmultisplit_width_mm?: number;
}

/** One facing outline segment (V4.26 facingexitchord): a
 * compact tuple — line [0, x1, y1, x2, y2], arc
 * [1, cx, cy, r, a0, a1, ccw01] (angles radians, ccw01 1 =
 * counter-clockwise a0 -> a1). Coordinates/radius exact
 * (unrounded, V4.26 facingexactcoord), angles rounded
 * 9 dp (V4.26 facingarc9dp; hugeradiusangle owns exact
 * angles), as the classifier emits them. Old estimates
 * may carry 6 dp angles / 3 dp or 9 dp coordinates. */
export type FacingSegTuple =
  | [0, number, number, number, number]
  | [1, number, number, number, number, number, 0 | 1];

/** The classifier's per-layer estimate. The shape depends on
 * the operation (read off the real job): a drill layer carries
 * hole_count / hole_dia_mm / depth_mm; a pocket layer carries
 * area / perimeter / min_width / corner_radius / depth plus
 * bbox_mm, loop_count, notches, shrink; a profile layer carries
 * perimeter / depth. Every field is optional because no one
 * operation carries them all — a drill est has no area, a
 * pocket est has no hole_count. */
/** One pocket loop's ring-fit record (V4.24 ringfit): the per-loop
 * geometry the estimator needs to price the bottom-level flat.
 * `perim_mm` / `shrink` are the loop's own perimeter and shrink
 * (the merged layer values are the sums over loops); `notches`
 * are the loop's own narrow-slot notches (the merged layer
 * value is the concatenation); `collapse_mm` is the largest
 * wall offset at which the loop still forms a ring. `start_mm`
 * (V4.16 pocket start_mm port) is the DESIGN loop's start
 * (loopStartMm — the same function the F6 through-cut `loops`
 * records use); the estimator prices the inter-loop rapids
 * from the cutting loops' starts when present. Emitted only
 * when known — an absent field means the layer predates the
 * records' starts, and the estimator falls back to the nominal
 * 10 mm approach. */
export interface LoopRingFit {
  perim_mm: number;
  shrink: number;
  notches: PocketNotch[];
  collapse_mm: number;
  /** Smallest proven-empty inward wall offset (mm,
   * v426offsetfailedwire, tabbedlobesplit §4.2): bisected on
   * offsetLoopAll — the trimming offsetter buildProfile
   * flies for a through-cut wire — rounded UP to 3 dp, 9999
   * when lobes survive every bracket. A through-cut wire at
   * wallOff >= lobe_collapse_mm produces no contour and
   * flies nothing (offset_failed); estProfile drops it from
   * every term. Distinct from collapse_mm, the NON-trimming
   * offsetLoop threshold a pinched wire flies lobes past.
   * Emitted on THROUGH_CUT wire records only; absent means
   * the record predates the field (or a pocket loop): the
   * estimator prices the wire as today, never invented. */
  lobe_collapse_mm?: number;
  /** Filled-loop trim knots (v426filledtrimknots emission,
   * v426filledmultiloopmarch aggregate consumer): one record
   * per filled set of this loop's notches — `min_dia_mm` the
   * tool-dia threshold the set fills at, `perim_mm` that
   * set's filled perimeter, `events` the filled contour's
   * piecewise-linear knots [d, contour, slope] measured on
   * the filled loop (events [] = measured linear). Absent
   * means no filled set deviates from linear, or the record
   * predates the field: the estimator prices the linear
   * filled form, never invented. Raw-outline knots must
   * never price a filled site (slot double-count). */
  filled_trim_events?: FilledTrimRecord[];
  /** Forming intervals above the first proven null
   * (v426polypocketbands poly form; v426pinchbandrecord
   * emits the same field for geom outlines on stack):
   * offsetLoop null-ness is non-monotone on pinched chord
   * loops, so a ring can form at a wall offset above
   * collapse_mm inside one of these [lo, hi] intervals —
   * a collapse skip must not skip there. Bands never create
   * a skip (null gaps are sampled null, not proven).
   * Emitted only when detected; absent means monotone or a
   * record predating the field, priced as before. */
  collapse_bands_mm?: [number, number][];
  /** Per-boundary subset-filled outline collapses
   * (v426partialfillcollapse): [boundary_mm, inclusive01,
   * collapse_mm] sorted by boundary (inclusive step first
   * at a shared boundary). Each notch joins the generator's
   * filled set at diameter boundary max(width, mouth) —
   * inclusive when mouth > width, exclusive when
   * width >= mouth — so the applicable step for a tool is
   * the last whose boundary the diameter has crossed, and
   * its collapse (loopCollapseMm on the outline bridged
   * with exactly that subset, ceil 3dp, 9999
   * never-collapses) is where the generator's rings stop.
   * The bbox march priced 7 rings on the L-4+8 form where
   * EM6.35 flies 1 (subset collapse 5.001; est 64.435 vs
   * flown 12.945). The last step is the all-filled
   * collapse. Emitted only on notch-carrying pocket loops;
   * absent means no notches or a record predating the
   * field — the estimator marches to min(bbox)/2 as
   * before, never invented. */
  filled_collapse_steps_mm?: [number, 0 | 1, number][];
  /** Entry anchor (V4.24 E3 entry/exit redesign): the outline's
   * start point (loopStartMm) and the unit OUTWARD normal there
   * (loopStartOutwardMm), in the classifier's local frame — the
   * layout translation shifts `start_mm` into sheet frame (the
   * outward normal is a direction and does not move). E3 reads
   * the pair to price the entry's entry/exit: entry =
   * rings[0].start - wallOff*v0, exit = rings[last].start -
   * (wallOff + march)*vLast (V4.26 exitanchor: v is the
   * offset direction below and march is the innermost-ring
   * march — the motion ends at the last ring's start, not
   * ring 0's). Absent when the normal cannot be determined
   * (E3 falls back to the centroid). */
  start_mm?: [number, number];
  outward_mm?: [number, number];
  /** This loop's own bbox (v426loopislandattr, widened
   * v426ringbboxemit): the merged layer bbox is the union
   * over loops, so the finish estimator's clipped-by-island
   * proof needs the loop's own sides to place the proving
   * side and the step-edge guard on a multi-loop layer, and
   * stripped-record host inference needs every loop's sides
   * to exclude non-host loops by containment. Emitted on
   * EVERY fresh pocket ring (THROUGH_CUT rings carry none —
   * no islands, no inference consumer); the layout
   * translation shifts it into sheet frame like the island
   * bboxes. Absent (old/stored/hand records, degenerate
   * poly) means that loop cannot be excluded: consumers
   * price/refuse as today, and a bogus bbox never proves
   * containment (validBox gates in toolplan). */
  bbox_mm?: [number, number, number, number];
  /** Offset direction vector at the outline's start (V4.26
   * exitanchor): v = fac*bisector (loopOffsetDirMm) — the
   * ring starts lie on the start vertex's bisector ray at
   * start_mm - d*v for offset d. Unit only at a tangent /
   * circle start; sqrt(2) at a 90-degree corner. A direction
   * — layout does not move it. Absent on old estimates (E3
   * falls back to the unit outward_mm). */
  /** Mixed sharp/fillet tangential exact-window record
   * (v426tangmixexactwindow): incircle radius, inset-area
   * coefficient S = sum tan(gap/2), and perim/(2r), emitted
   * only on a mixed tangential outline (lines tangent to
   * one incircle, vertices sharp or fillet arcs tangent to
   * neighbouring lines, at least one of each). The
   * estimator drops the loop when S*(r-wallOff)^2 < 1e-6
   * with collapse in the producer band — the generator
   * flies no ring at the exact inradius. Absent otherwise. */
  tangmix_inradius_mm?: number;
  tangmix_coeff?: number;
  tangmix_perim_coeff?: number;
  offset_mm?: [number, number];
  /** Trim-event knots (v426trimregimepiecewise,
   * finishprofiletrim §4.1): one [d_mm, contour_mm,
   * post_trim_shrink] triple per knot of the loop's inward
   * contour length P(d) past the first offset trim, measured
   * by the classifier on offsetLoopAll itself
   * (loopTrimEvents). The linear perim - shrink*d is exact
   * only pre-trim; past a trim P(d) jumps (spike up, tab /
   * dumbbell down) and its slope decays to the body shrink,
   * so no form over (perim, shrink, collapse) prices both
   * signs. Pricing: linear until the first event, then
   * contour_i - post_trim_shrink_i*(d - d_i). Emitted ONLY
   * when P(d) deviates from linear/Steiner by > 0.05 mm at
   * a priced offset (conditional emission — trim-free loops
   * and parity manifests stay byte-identical). Absent means
   * no trim regime or a record predating the field: the
   * estimator prices linear/Steiner as before, never
   * invented. Layout-invariant (lengths, not positions). */
  trim_events?: [number, number, number][];
  /** This loop's convex tangent arcs, [sweep_rad, radius_mm]
   * (v426hairpintipouter, hairpinfilletedtip §4.3): the
   * per-loop form of the layer's tip_arcs — the add-back
   * (2*tan(theta/2) - theta) * min(d, r) per arc on the
   * loop's linear shrink contour perim_mm - shrink*d, exact
   * at every flown offset measured (rounded rect r2 ring
   * 54.600 vs linear 51.166 at d 3.175; filleted spike hw5
   * 70.347 vs 64.999). Emitted only when non-empty; absent
   * prices as before. */
  tip_arcs?: [number, number][];
  /** Lobe inradius (mm, v426pinchloberecord): the smallest
   * inward offset proven to leave no lobe (loopLobeInradiusMm
   * grid upper bound on the inradius, rounded UP to 3 dp). A pinch-form wire whose
   * bbox min dimension exceeds the tool diameter carries no
   * min-width vanishing proof and its collapse_mm collapses
   * at the neck whether lobes fly or not (kookabus P02 loop
   * 1 collapse 0.443 lobes 0 at EM1.59 vs P03 collapse 0.201
   * lobes 1); this record separates them (0.651 vs 1.349 at
   * wallOff 0.794). Emitted only on through-cut wires where
   * it can prove vanishing min-width cannot (inradius at or
   * below the largest candidate wall offset and below
   * minDim/2); absent means no such proof is carried and
   * the estimator prices as today, never invented. */
  lobe_inradius_mm?: number;
  /** This loop's slit-capable narrowest width
   * (v426nonrectslitwidth, pocketslitguard §4.2): the
   * child_outers min_width_mm convention on the ring
   * record — narrowest passage (bbox min side folded
   * with the parallel-wall gap), emitted only when
   * collapse_mm exceeds width/2 by the offsetter slit
   * tolerance, so a stadium/disc slit (collapse ==
   * width/2, no lobe at width just under the tool
   * diameter) carries no field and cannot phantom-
   * price. Estimator collapse proofs stand a guard-
   * band collapse corroborated by min_width in
   * (2*wallOff-0.021, 2*wallOff). Absent means not
   * slit-capable or a record predating the field. */
  min_width_mm?: number;
  /** Collinear-split square width (= side)
   * (v426sqdiscsplit, sqdiscwindow §4.3): a true square
   * with exactly one collinear split vertex (5 pts,
   * lines/poly only), width 2*R*cos(pi/4) at 6 dp, emitted
   * only width<=25.4. In the degenerate window
   * (2*wallOff, 2*wallOff+0.00099] the generator flies
   * nothing (offset inset-area guard; measured no-fly width
   * excess 0.001000000 at every wall/rotation, between the
   * triangle and pentagon windows) while producer collapse
   * reads wallOff+0.026 and the hand form
   * collapse~=apothem, both above the wall offset — the
   * estimator drops it there with collapse in
   * (wallOff-0.01, wallOff+0.036]. Absent means not a
   * square / predating record: price as today. */
  sqdiscsplit_width_mm?: number;
  /** Multi-split square width (v426sqdiscmultisplit): >=2 collinear split vertices, same degenerate-window drop. */
  sqdiscmultisplit_width_mm?: number;
}

/** One segment of a part's outer outline (v426outlinethread):
 * the classifier's profile wire in est-record form, so the
 * planner can price the generator's neighbour-outline
 * lead-in cap (capLeadIn) instead of the full ramp.
 * ["L", x1, y1, x2, y2] line; ["A", cx, cy, r, a0, a1] arc
 * with angles in DEGREES, the span read CCW from a0 to a1
 * (the classifier stream's convention — the geometric arc
 * set, traversal direction is not carried); ["C", cx, cy, r]
 * full circle; ["P", x1, y1, x2, y2, ...] a spline edge's
 * discretised chords. Coordinates/radii/angles exact
 * (v426outline3dpexact: at 3 dp a pinched wire's neck
 * recorded as exactly 2*wallOff priced the bare form
 * instead of the flown lobe split); layout translation
 * shifts coordinates unrounded, radii/angles stand. A
 * stored 3 dp record is the record and prices as before. */
export type OutlineSegRecord =
  | ["L", number, number, number, number]
  | ["A", number, number, number, number, number]
  | ["C", number, number, number]
  | ["P", ...number[]];

export interface LayerEstimate {
  area_mm2?: number;
  perimeter_mm?: number;
  min_width_mm?: number;
  corner_radius_mm?: number | null;
  /** Pocket floor-wall fillet radius (mm, V4.17): the radius of
   * the fillet face at the pocket floor, when the model has one
   * (null when the floor meets the wall sharp). The planner
   * emits a bull-nose finish for it; the generator's finish
   * pass leaves the fillet. This is NOT corner_radius_mm —
   * that is the pocket outline's tightest IN-PLANE corner. */
  floor_fillet_radius_mm?: number | null;
  depth_mm?: number;
  hole_count?: number;
  hole_dia_mm?: number;
  bbox_mm?: [number, number, number, number] | null;
  loop_count?: number;
  /** Per-loop records on a through-cut layer (V4.24 Finding-6
   * start_mm port): one record per through-cut wire, in wire
   * order (V3's `loops` shape, step_to_vcarve.py). The estimator
   * prices the inter-loop rapids from `start_mm` when present
   * and its length matches `loop_count`; layers without it fall
   * back to the nominal 10 mm approach. */
  loops?: ThroughCutLoopRecord[];
  notches?: PocketNotch[];
  /** Filled-outline tangent arcs (v426filledtipaddback): the
   * ChildOuterRecord.filled_tip_arcs form on the pocket
   * outline — estPocketFilled's ring lengths add the same
   * per-arc term at each ring's offset. Emitted only when
   * non-empty; the merge concatenates per outline, like
   * notches. Absent/hostile prices as before. */
  filled_tip_arcs?: [number, number][];
  shrink?: number;
  /** Merged convex tangent arcs, [sweep_rad, radius_mm]
   * (v426hairpintipouter): the union over the layer's loops
   * (merge concatenates, like contour_arcs), so merged
   * shrink consumers — pocket ring sums, through-cut and
   * finish contours — price the arc-vanish add-back
   * (2*tan(theta/2) - theta) * min(d, r) per arc on the
   * merged linear contour. The per-loop form rides
   * loop_rings[].tip_arcs. Emitted only when non-empty;
   * absent (or a stored record predating the field) prices
   * the linear/Steiner form as before. */
  tip_arcs?: [number, number][];
  /** Filled-outline kinked-arc record (v426filledkinkedarc):
   * the pocket-outline form of ChildOuterRecord's
   * filled_kink_* fields — same semantics (base_delta =
   * spliced-outline contour base minus shrink, per-arc
   * [theta, r, dIn, dOut, lenIn, lenOut] records, dmax the
   * filled outline's collapse). estPocketFilled prices ring
   * lengths as linear - base_delta*d + regime corrections
   * at d < dmax when every candidate notch fills; absent/
   * hostile/tangent-only prices linear as before. Merge sums
   * base_delta, concatenates arcs, and takes the min dmax. */
  filled_kink_base_delta?: number;
  filled_kink_arcs?: [number, number, number, number, number, number][];
  filled_kink_dmax_mm?: number;
  /** Facing contour factors (V4.24 facing contour-shrink): the
   * two numbers estFacing needs to price the generator's
   * `offsetLoop(loop, -toolR)` contour exactly, at ANY tool
   * radius — a single number cannot carry it, because the
   * factor is tool-dependent: an arc survives while the tool
   * radius is below its radius and drops once the tool reaches
   * it (the generator swings around the arc centre while
   * toolR ≤ 2r, v426p02facing; kookabus P01: r=3 arcs vanish at EM12.70,
   * factor 7.189; the same arcs survive at EM6.35, factor 2π).
   * `contour_sharp` is the miter sum over the outline's
   * junctions — Σ 2·tan(θ/2) — so a sharp rectangle reads 8, a
   * circle or rounded rect reads 0; `contour_arcs` is one
   * [sweep, radius] pair per arc ([radians, mm], sweep signed
   * in traversal direction: positive convex, negative concave;
   * a lone circle reads [[2π, r]]). `contour_round` (V4.14
   * facing corner wedge) is the round-join sum over the
   * outline's convex LINE-LINE junctions — Σ (θ + 2·tan(θ/2)),
   * θ the winding-normalised turn angle — so a sharp rectangle
   * reads 4·(π/2 + 2) = 14.283, a circle or rounded rect reads
   * 0: the facing contour takes a round join at those junctions
   * (the tool centre swings around the vertex), and a round join
   * is longer than the miter by toolR·(θ + 2·tan(θ/2)). Emitted
   * on the facing est and on the profile est (the facing fix-up
   * copies the profile est for an appended facing layer).
   * `contour_sharp` and `contour_round` are ALWAYS emitted
   * (even 0 — they signal the fields exist); `contour_arcs`
   * only when non-empty. Absent `contour_sharp` means the layer
   * predates the fields and the estimator falls back to 2π.
   * M1's single-number `contour_shrink` was replaced by this
   * pair in M2 — the measurement showed the factor is
   * tool-dependent, so the single number was the wrong form
   * (see the battery log §1).
   * `contour_round_joins` (V4.14 follow-up (a)) is the
   * per-junction form of `contour_round`: one [θ, dMax] pair
   * per convex LINE-LINE junction ([radians, mm], θ the
   * winding-normalised turn angle, in wire order) — dMax is the
   * largest tool radius at which the generator emits the round
   * join at that junction (bisection on the generator's own
   * gouge guard: a corner shadowed by a nearby wall keeps its
   * miter — kookabus P02's 4 mm notch joins read dMax 2.026,
   * so they price at no tool the plan uses; a free corner reads
   * ~half the part size, 9999 when the guard never refuses).
   * estFacing charges a junction's term only when toolR ≤ dMax
   * (and the miter stands off the vertex — see estFacing); an
   * absent field means the layer predates it and the estimator
   * falls back to the scalar `contour_round` (the unconditional
   * price — the P02 over-price — for old estimates). Emitted
   * only when non-empty, like `contour_arcs`; the merge case
   * concatenates per outline. Aggregate guard
   * (v426roundjoinagg): the charged joins sum can never
   * exceed the scalar `contour_round` (the sum over all
   * such junctions) beyond 3-dp rounding drift — an
   * inconsistent aggregate, or one past 1000/loop with no
   * usable scalar carried, prices the absent-field
   * fallback in estFacing.
   * A `contour_arcs` entry may carry a third element, the
   * swing dMax (v426swingprice), and a fourth, the swing
   * dMin (v426swingnontangent): [θ, r, dMax] / [θ, r, dMax,
   * dMin] with [dMin, dMax] the tool-radius interval on which
   * the generator emits the vanished-arc swing at that arc
   * (scan + bisection on the generator's emission predicate —
   * natural ends, miter, neighbour survival, gouge guard: a
   * 40x11 rounded rect's r=4 corners read dMax 4.525, so
   * EM9.53 prices no swing there; a 5deg-kinked neighbour
   * reads dMax = r, never emits; a 2deg kink reads
   * [5.282, 8], refusing below dMin; a free arc swings at
   * every radius in (r, 2r] and stays a pair). estFacing
   * charges the swing growth only when dMin ≤ toolR ≤ dMax
   * (on top of toolR ≤ 2r; absent dMin means r); an absent
   * third element means a free arc or a layer predating the
   * field, and the estimator prices the growth
   * unconditionally — exact for the free arc, the old
   * over-price for old estimates. The merge case concatenates
   * per outline, like the pairs. The NET sweep is consistency-
   * checked against the sharp/round junction evidence
   * (v426arcaggconsistency): |sum theta| past 2*pi*loops +
   * |contour_sharp| + round (+ 3 dp slack) prices the
   * absent-field fallback in both consumers — a legit
   * many-reflex comb's large net sweep arrives with the large
   * sharp/round sums that pay for it. A mixed-sign aggregate (net
   * sweep ~0, sum |sweep| large, tiny radii) is a legit
   * descriptor form — a tiny-fillet comb reads exactly that —
   * and prices its aggregated vanish corrections as flown
   * (v426mixedsignarcagg decision pin in contour_guard).
   * On a CONCAVE entry
   * (theta in (-(pi-0.01), 0)) a third element of exactly 1
   * is instead the shallow-dip flag (v426shallowconcavegap):
   * collinear line neighbours, so at outward d >= r the
   * generator heals the dropped arc with the two
   * mouth-corner arcs and the estimator prices that heal
   * rather than the tangent-fillet vanish term. */
  contour_sharp?: number;
  contour_arcs?: ([number, number] | [number, number, number] | [number, number, number, number])[];
  contour_round?: number;
  contour_round_joins?: [number, number][];
  /** Far-join outward clearance records (v426farjoinland,
   * asymmouthjoin §4.2): one [θ, dMaxOut] pair per convex
   * line-line junction whose outward round-join arc the
   * generator's gouge guard refuses past dMaxOut (a step
   * wall within d of the far corner) — there the miter
   * flies, longer than the factor's round arc by
   * (2·tan(θ/2) − θ)·d, which outerContourPerim adds after
   * the 2π cap only when d > dMaxOut. Junctions admitted
   * at every priced radius, and rect/V-notch mouth
   * junctions (their trim terms price the mouth form),
   * carry no record. Absent field prices the factor — the
   * old under-price. Emitted only when non-empty, like
   * `contour_round_joins`; the merge case concatenates per
   * outline. A hand/stored record that is malformed,
   * implausible, or matches no contour_round_joins θ
   * (multiset) prices Steiner per loop. */
  contour_round_joins_out?: [number, number][];
  /** Kink-join records (v426kinkstub, miterkinkprice §4.1):
   * one [δ, dMin, dMax] triple per convex kink junction next
   * to an arc (line-arc, arc-line, arc-arc; δ the
   * winding-normalised turn angle, radians) where the
   * generator emits a round-join detour (stubs + join arc)
   * while the arc survives — longer than the miter baseline
   * the sharp sum prices by toolR·(δ + 2·tan(δ/2)) per
   * junction, the round-join term. Emission is a WINDOW in
   * tool radius (the offset curves' intersection must stand
   * off the vertex by more than toolR + 0.01, and the join
   * arc must pass the gouge guard), so the record carries
   * both edges: estFacing charges the term only when
   * dMin ≤ toolR ≤ dMax. Absent field (a layer predating it,
   * or no kink junction emits at any radius) prices the
   * miter baseline — the old under-price. Emitted only when
   * non-empty, like `contour_arcs`; the merge case
   * concatenates per outline. A charged record whose window
   * edges are not numeric finite with 0 ≤ dMin and
   * dMax ≤ 9999 (the never-refuses sentinel), or a malformed
   * field/entry, prices the absent-sharp fallback instead
   * of charging (v426kinkwindowinward); gated-off windows
   * keep the miter price. Aggregate guard
   * (v426inwardkinkagg): estFacing prices the absent-sharp
   * fallback when the charged entries outnumber the arcs
   * that could carry them (count > 2*contour_arcs + 2/loop)
   * or their term sum passes 1000/loop. */
  contour_kink_joins?: [number, number, number][];
  /** Outer-notch trim records (v426trimrecord, outersteiner
   * §4.1): one [width_mm, depth_mm, landPrev_mm, landNext_mm]
   * tuple per rectangular
   * notch in the outer outline (three line segs, turns
   * +90/-90/-90/+90, equal sides, straight mouth neighbours).
   * The exact outward factor cannot see the offset trim: a
   * notch narrower than 2d fills (U-notch4 flown 220.276 vs
   * factor 257.209 at d 3.175) and a shallow notch (depth
   * < d, width >= 2d) flies (4-pi)*d LONGER than the factor.
   * The lands (v426trimnotchpairinteract) are the
   * mouth-neighbour lengths where that neighbour ends at a
   * concave right-angle corner (-1 otherwise); a land
   * shorter than d interacts with the trim and
   * outerContourPerim adds the per-land excess (wide-deep
   * plain path (2-pi/2)d, trim-path forms in its docstring).
   * Legacy [width, depth] pairs price without lands.
   * outerContourPerim applies both corrections from this
   * record, plus the filled+shallow interaction delta
   * (v426trimnotchinteract: a filling notch switches the
   * loop to the trimming offsetter, shortening each
   * shallow notch's detour); absent field (a layer
   * predating it, or no
   * rectangular notch) prices the factor — the old trim
   * over-price. Emitted only when non-empty, like
   * `contour_arcs`; the merge case concatenates per outline.
   * A record may carry a third element, the loop index
   * (v426trimmergedloopnotch): [width, depth, loop] with
   * loop the outline's index within the layer, so a merged
   * layer can tell a filled+shallow pair on the SAME loop
   * (the trimming offsetter flies round mouth arcs at the
   * shallow notch — trimnotchinteract) from a split pair
   * across loops (additive exact). All-or-nothing: any
   * valid untagged/bogus-tagged record on a merged layer
   * keeps the additive price for every notch. Malformed
   * field/entry forms price nothing (the factor, legit
   * siblings standing), never throw or charge by
   * coercion (v426kinkwindowinward). A charged record
   * whose width or depth exceeds the bbox diagonal is
   * impossible geometry (both are outline segment lengths
   * inside the bbox; the diagonal, not the max side — a
   * rotated legit notch's depth exceeds the max side) and
   * prices Steiner per loop; absent/implausible bbox and
   * gated-off records keep today's price
   * (v426notchplausiblecap). Aggregate guard
   * (v426notchaggregatebound): records are disjoint outline
   * seg triples, so sum(2*depth+width) cannot exceed
   * perimeter_mm; past it a charged record prices Steiner
   * per loop, bbox or no bbox. Both guards keep-both,
   * neither reads the other's state. */
  contour_outer_notches?: ([number, number] | [number, number, number] | [number, number, number, number] | [number, number, number, number, number] | [number, number, number, number, number, number, number])[];
  /** Outer-channel trim records (v426nonrecttrimrecord,
   * trimrecord §4.1): one [mouth_mm, chain_mm, factorExc,
   * clearance_mm] tuple per non-rectangular excursion cut
   * into a straight edge (arc-bottom, unequal sides,
   * trapezoid/dovetail, hook/spiral channel, bulb chamber).
   * Once d > mouth/2 and d >= clearance (the void's largest
   * inscribed radius, ceil3) the outward contour bridges
   * the mouth and outerContourPerim prices the bridged form
   * instead of the factor. Declared here for the gap-band
   * composition (v426lobegapband): the channel clearance
   * (grid + step margin, ceil3) sits above the lobe
   * record's clearance (grid + refine, floor3), and the
   * band between them flies bridged-exact while both
   * sibling gates price the factor — outerContourPerim
   * prices the bridged form inside that band when a
   * matching lobe record proves the excursion. Emitted
   * only when non-empty; the merge case concatenates per
   * outline. Absent field prices the factor. */
  contour_outer_channels?: [number, number, number, number][];
  /** Elbow/chamber lobe-band records (v426elbowlobeband,
   * nonrecttrimrecord §4.1): one [mouth_mm, chain_mm,
   * factorExc, clearance_mm, d0, lobe0, ...] record per
   * line-chain excursion whose void clearance exceeds
   * mouth/2, carrying lobe-perimeter knots sampled from
   * the void-extended erosion. In the band d0 = mouth/2 +
   * 0.02 <= d < clearance (floor3) the contour bridges the
   * mouth and still flies the surviving lobe, priced
   * bridged + lobe(d); at/above clearance the bridged
   * regime is the channel record's gate, with the
   * clearance gap band between the two gates priced by
   * v426lobegapband (see contour_outer_channels). Emitted
   * only when non-empty; the merge case concatenates per
   * outline. Absent field prices the factor. */
  contour_outer_lobes?: number[][];
  /** Outer V-notch trim records (v426trimvnotch, trimrecord
   * §4.1; unequal v426unequalvtrim): one
   * [width_mm, depth_mm] pair per symmetric V-notch in
   * the outer outline (two equal line slopes, turns
   * +phi/-2phi/+phi, straight mouth neighbours), extended
   * to [width, depth, landPrev, landNext, riserPrev,
   * riserNext] when the classifier records the mouth
   * lands / channel risers (v426twonotchchannel: narrow
   * channel w+lands < 2d fills whole, priced as an
   * excursion replacement; legacy pairs price as before),
   * and one [width_mm, depth_mm, min_arm_mm] triple per
   * unequal V-notch (apex foot splitting the mouth
   * unevenly; min_arm is the smaller mouth split, pricing
   * is symmetric in the arms).
   * The exact outward factor cannot see the offset trim:
   * the mouth join arcs gouge the opposite slope once d
   * nears width/2, so the generator keeps the mouth miters
   * (flown longer than the factor), and past the apex
   * miter's join tolerance the split path bridges the
   * mouth (V4x20 flown 220.275 vs factor 201.990 at
   * d 3.175). outerContourPerim applies the regime
   * corrections from this record; absent field prices the
   * factor. The lands (v426twonotchinteract) are the
   * mouth-neighbour lengths to a concave right-angle
   * corner (-1 otherwise, legacy 2-tuples carry none): a
   * land shorter than d flies off the additive price
   * (mouth miter / slope-or-arc trim / bridge switch by
   * regime — outerContourPerim). A record set whose
   * charged corrections exceed perim + 1000*d*loops is
   * inconsistent with the est (hostile extreme aspect)
   * and prices Steiner per loop (v426vnotchbridgecap).
   * A record set whose apex sum 4h/w exceeds
   * b - contour_sharp plus the capped arc-kink allowance
   * is inconsistent with the outline's sharp sum and
   * prices Steiner per loop (v426sharpconsistency).
   * Emitted only when non-empty, like
   * `contour_arcs`; the merge case concatenates per
   * outline. */
  contour_outer_v_notches?: ([number, number] | [number, number, number] | [number, number, number, number] | [number, number, number, number, number, number])[];
  /** Outer-channel trim records (v426nonrecttrimrecord,
   * trimrecord §4.1 / trimvnotch §4.4): one
   * [mouth_mm, length_mm, factor, clearance_mm] record per
   * non-rectangular excursion (arc-bottom notch, unequal
   * sides, trapezoid/dovetail, hook/spiral channel, bulb
   * chamber) cut into a straight outer edge — the general
   * form of the rectangular notch record above. `length`
   * is the excursion chain's length, `factor` its
   * contribution to the outward contour factor (mouth +
   * interior junction terms + arc sweeps), `clearance`
   * the excursion void's largest inscribed radius
   * (sampled, rounded up). Once the offset bridges the
   * mouth the flown contour replaces the excursion with
   * the mouth segment plus the two mouth-corner arcs, so
   * outerContourPerim corrects the factor price by
   * -(length-mouth) - factor*d + bridge excess (the
   * rectangular and V-notch corrections are this form
   * specialised; those shapes keep their own records and
   * carry no channel record). The correction gates on
   * d > mouth/2 and d >= clearance unconditionally —
   * below clearance a chamber lobe survives and the
   * factor price stands (an elbow channel's clearance
   * sits under mouth/2, so its gate is the mouth one). Absent field (a layer predating it, or
   * no such excursion) prices the factor — the old trim
   * mis-price (hook flown 220.276 vs factor 279.861,
   * spiral 220.276 vs 362.410 at d 3.175). Emitted only
   * when non-empty, like `contour_outer_notches`; the
   * merge case concatenates per outline. */
  /** Short mixed-segment records (v426shortsegmentrecord,
   * trimnotchpairinteract §4.1): one length (mm) per line
   * segment between concave/convex right-angle corners,
   * recorded-notch sides/lands excluded. At R < d the
   * outward contour flies (2-pi/2)d over the factor on
   * the plain path, E1(R) on the trimming path;
   * outerContourPerim applies it. Absent field prices
   * the factor. Emitted only when non-empty; merge
   * concatenates per outline. */
  contour_short_segments?: number[];
  /** Elbow/chamber lobe-band records (v426elbowlobeband,
   * nonrecttrimrecord §4.1): one flat record per line-chain
   * excursion whose void clearance exceeds mouth/2 —
   * [mouth_mm, chain_mm, factor_exc, clearance_mm,
   * d0, lobe0, d1, lobe1, ...] with (d, lobe_mm) knots of
   * the surviving void-lobe perimeter. In the band
   * mouth/2 + 0.02 <= d < clearance the outward contour
   * bridges the mouth AND flies the lobe (hook s6 flown
   * 226.540 vs factor 275.861 at d 3.175; bulb 263.204 vs
   * 286.498); outerContourPerim prices bridged + lobe
   * there. At d >= clearance the bridged form is the
   * channel record's regime (v426nonrecttrimrecord,
   * disjoint by gate); below the band the factor stands.
   * Absent field prices the factor. Emitted only when
   * non-empty; the merge case concatenates per outline. */
  /** Outer bottom-notch trim records (v426shallowbottomtrim,
   * nonrecttrimrecord §4.2): one [mouth_mm, x1_mm, h1_mm,
   * x2_mm, h2_mm] tuple per three-line-seg excursion in the
   * outer outline whose bottom corners are concave and
   * whose bottom does not widen past the mouth (in the
   * mouth frame the bottom corners sit at (x1, -h1) and
   * (-x2, -h2) from the mouth centre, x1/x2 <= mouth/2) —
   * the narrowing trapezoid (mouth 4, bottom 2, depth 20:
   * partial trim below mouth fill, flown 227.402 vs factor
   * 246.813 at d 1.5875) and the unequal-side shallow
   * notch (w20 h1/3 flies (4-pi)*d over the factor at
   * d 3.175; w12 h1/3 filled flies 2.662 under the pure
   * mouth bridge at d 6.35). outerContourPerim prices the
   * chain's own offset form from the record (mouth-arc
   * gouge guard, miter detour, trimmed envelope); absent
   * field prices the factor. Rectangular notches keep
   * contour_outer_notches, symmetric V keeps
   * contour_outer_v_notches, widening (dovetail/chamber)
   * bottoms and mouth > 50 carry no record. Emitted only
   * when non-empty, like `contour_arcs`; the merge case
   * concatenates per outline. */
  contour_outer_bottom_notches?: [number, number, number, number, number][];
  /** Lobe-window envelope records (v426lobewindowprice,
   * shallowslantlobe §4.1): one [mouth_mm, lobe_death_mm,
   * clearance_mm, x1, y1, x2, y2, ...] record per shallow
   * line-chain excursion (trapezoid / penta) whose spike
   * lobe survives past the channel clearance — interior
   * chain points in the mouth frame (mouth endpoints
   * (±mouth/2, 0), interior y < 0). Inside the window
   * clearance <= d < lobe_death (and d > mouth/2) neither
   * the factor nor the bridged channel price is flown
   * (trap w12b2h3 bridged err +2.478 at d 6.35, factor
   * +0.255; trap w8b6h2 factor -1.228 / bridged -0.975 at
   * d 4.7625): the flown contour is the trimmed offset
   * envelope of the chain (spike miter or mouth-arc form),
   * which outerContourPerim prices as a delta on the
   * bridged section. Past lobe death the bridged price is
   * exact and the record is inert. Emitted only when
   * non-empty; the merge case concatenates per outline. */
  contour_outer_lobe_windows?: number[][];
  /** Outward kink-join records (v426kinkfinish, kinkstub
   * §4.3): one [δ, dMin, dMax] triple per convex kink
   * junction next to an arc where the generator's OUTWARD
   * offset flies a plain join arc of sweep δ — shorter than
   * the miter baseline the sharp sum prices by
   * (2·tan(δ/2) − δ)·d per junction, the excess
   * outerContourPerim's 2π cap absorbs only when no reflex
   * corner pulls the factor below the cap. The outward
   * emission window differs from contour_kink_joins' inward
   * detour window (kink8: inward [2.592, 3.581], outward
   * from d ≈ 7.42), so it carries its own edges:
   * outerContourPerim subtracts the excess only when
   * dMin ≤ d ≤ dMax (dMax 9999 when the gouge guard never
   * refuses); a charged window outside the emitted form
   * (dMin < 0 or dMax > 9999, v426kinkwindowguard) prices
   * the Steiner fallback, gated-off windows keep the miter
   * price. Absent field (a layer predating it, or no
   * kink junction emits outward at any radius) prices the
   * miter baseline — the old over-price. Emitted only when
   * non-empty, like `contour_kink_joins`; the merge case
   * concatenates per outline. A hand/stored record whose
   * charged δ is implausible (outside [0, π), term over the
   * contour-guard cap, or charged excess summing over
   * 1000/loop) prices Steiner per loop instead
   * (v426kinkjoinbogus). */
  contour_kink_joins_out?: [number, number, number][];
  /** Semicircular-bite neighbour records (v426arcbitemouth,
   * concavearcbite §4.2): one [r, turnA, turnB, L1, L2,
   * farPrev, farNext] record (mm / radians, CCW traversal)
   * per concave bite arc (contour_arcs theta in
   * [-pi-0.01, -pi]) whose neighbours and far neighbours
   * are lines — the mouth junction turns, neighbour
   * lengths, and far-end junction turns. Past d = r the
   * bite drops outward and the flown length depends on
   * that neighbour geometry (angled mouths miter-trim,
   * flat/slanted mouths fly a join arc plus the moves
   * diagonal, a short neighbour shortens the diagonal);
   * outerContourPerim prices the exact local form from
   * the record at r <= d <= 2r. Absent field (a layer
   * predating it, or no recordable bite) prices the
   * factor / bounded bite term — the old residual.
   * Emitted only when non-empty, like contour_arcs; the
   * merge case concatenates per outline. */
  contour_arc_bites?: [number, number, number, number, number, number, number][];
  /** Smallest proven-null INWARD offset (mm,
   * v426islandchannelrecord, nonrecttrimrecord §4.5): the
   * facing contour is offsetLoop(outline, -toolR,
   * {join:"round"}), which returns null whole when a
   * channel/tab neck is narrower than 2*toolR (tab4:
   * null from d 2.001, generator flies raster only,
   * contour_offset_vanished) — estFacing priced the full
   * factor contour (259.949 mm at d 3.175) as a phantom.
   * Bisected on offsetLoop itself (the island
   * contour_max_mm convention mirrored inward), rounded
   * UP to 3 dp, emitted on profile+facing ests only when
   * the vanish precedes the bbox min-side vanish
   * estFacing already prices. estFacing prices no
   * contour/entry at toolR >= contour_inward_max_mm.
   * Absent means no early vanish or the record predates
   * the field: price as today, never invented. */
  contour_inward_max_mm?: number;
  /** Bite-chain records (v426twobiteshared, arcbitemouth
   * §4.3): one flat record per maximal semicircular-bite
   * cluster a single-bite record cannot carry — two bites
   * sharing a neighbour line, a bite with a tangent arc
   * neighbour, or a tangent arc past the neighbour line.
   * Record form [farPrev, (kind, size, theta, turnAfter)
   * x elements] (mm / radians, CCW traversal): kind 0 line
   * (size = length, theta 0), kind 1 arc (size = r, theta
   * = signed sweep, a bite reads ~-pi); boundary elements
   * are lines, farPrev/farNext (the last turnAfter) are
   * the far junction turns. outerContourPerim replicates
   * the generator's local joins from the record at
   * rMax <= d <= 2*rMax (a concave arc element only while
   * d < R, before its vanish term fires). Absent field (a
   * layer predating it, or no recordable cluster) prices
   * the factor / bounded bite term — the old residual.
   * Emitted only when non-empty, like contour_arcs; the
   * merge case concatenates per outline. */
  contour_arc_bite_chains?: number[][];
  /** Stair-tread composition records (v426stairtreadcompose,
   * shortsegmentrecord §4.1): one [convexFirst, ...lengths_mm]
   * per maximal run of >= 4 mixed concave/convex segments (a
   * staircase). Adjacent short segments compose
   * sub-additively — a convex-shared riser/tread pair flies
   * one plain excess, not two — so outerContourPerim prices
   * the run's composed target and nets out any short-segment
   * records already pricing its segments. Emitted only when
   * non-empty; merge concatenates. */
  contour_stair_treads?: number[][];
  /** Notch-land + riser composition records
   * (v426stairtreadcompose): one [land_mm, riser_mm, width_mm,
   * depth_mm] per recorded-notch mouth land ending at a
   * concave corner with a mixed riser beyond it. The wide-deep
   * plain-path pair flies min(plain(land)+plain(riser),
   * plain+2(d-max(land,riser))); outerContourPerim prices that
   * target net of the land/short records already pricing the
   * pair. Emitted only when non-empty; merge concatenates. */
  contour_land_risers?: [number, number, number, number][];
  /** Arc-both bite records (v426arcneighbourbite,
   * twobiteshared §4.2): one [r, thetaPrev, Rprev,
   * thetaNext, Rnext] record (mm/radians) per semicircular
   * bite with tangent convex arc neighbours on both sides
   * and line far neighbours. At d >= r the bite drops and
   * the offset neighbour arcs trim at their outer
   * circle-circle intersection; outerContourPerim
   * subtracts the arc-arc trim correction at r <= d <= 2r
   * while the trim point stays on both spans. Absent field
   * (a layer predating it, or no such bite) prices the
   * factor bound — the old over-price (10.997 mm/contour
   * at d10 on R8+r5+R6). Emitted only when non-empty, like
   * `contour_kink_joins_out`; the merge case concatenates
   * per outline. */
  contour_arc_bite_both?: [number, number, number, number, number][];
  /** Hook/keyhole neighbour records (v426hookneighbourwall,
   * hookarcbite §4.1): one [phi, r, turnA, turnB, L1, L2,
   * farPrev, farNext] record (mm / radians, CCW traversal,
   * phi = -theta) per concave hook arc (contour_arcs theta
   * in [-2pi, -pi-0.01)) whose neighbours and far neighbours
   * are lines — the mouth junction turns, neighbour
   * lengths, and far-end junction turns. Past d = r the arc
   * drops outward and the flown bridge depends on that
   * neighbour geometry (keyhole walls past the socket form
   * keep up to +50.167 mm/contour residual after the socket
   * term at d = 6.25); outerContourPerim prices the exact
   * local form from the record at r <= d <= 6.35. Absent
   * field (a layer predating it, or no recordable hook)
   * prices the factor / socket bound — the old residual.
   * Emitted only when non-empty, like contour_arcs; the
   * merge case concatenates per outline. Full precision,
   * not 3 dp like the other est fields: the socket
   * bridge discriminant is exactly zero at
   * turnA = turnB = phi/2 and rounding flips the
   * reconstructed bridge topology (fix round). */
  contour_arc_hooks?: [number, number, number, number, number, number, number, number][];
  /** Mouth-closed records (v426mouthclosedbite, hookarcbite
   * §4.2): one [theta, radius_mm, wall_mm] triple per concave
   * arc past the bite (theta < -pi) with canonical mouth
   * neighbours — a socket (neighbours collinear with the mouth
   * chord, wall 0) or a keyhole (parallel walls perpendicular
   * to the chord, equal length wall_mm, far neighbours
   * parallel to the chord). The mouth closes at offset
   * d = r*sin(-theta/2); past it (and below r) the generator's
   * trim drops the walls and flies a bridge + inner lobe the
   * factor over-prices by S(-theta, r, d) + 2*wall_mm
   * (outerContourPerim). Angled/radial walls and kinked hooks
   * carry no record — closure there is neighbour-set and the
   * factor bound stands; diverging keyhole walls likewise
   * carry none beyond 0.0001mm net top widening (fix round:
   * the widening w*tan(tilt) shifts closure unbounded in w
   * and under-priced flown inside the direction tolerance).
   * Emitted only when non-empty, like
   * `contour_kink_joins_out`; the merge case concatenates per
   * outline. */
  contour_arc_mouths?: [number, number, number][];
  /** Arc clusters for the exact miter-baseline price
   * (v426miterkinkprice, swingnontangent §4.1): the vanished-
   * arc miter term is exact only for tangent line neighbours
   * — a kink delta at an arc junction, or an adjacent arc
   * neighbour, leaves estNoSwing - flown 0.016-0.812 mm/level
   * at EM9.53 (growing with delta/R), and contour_arcs +
   * contour_sharp do not carry the deltas/neighbour radii to
   * correct it. One record per maximal arc run whose
   * correction can be nonzero (2+ arcs, or a kinked junction);
   * estFacing reconstructs the exact offset chain from the
   * record and adds the difference, gated on no arc in the
   * cluster charging swing growth (swing-emitted prices
   * already exact). Absent means the layer predates the field
   * and keeps the old miter price. Emitted only when
   * non-empty, like contour_arcs; the merge case concatenates
   * per outline, re-indexing arc_indices into the merged
   * contour_arcs. */
  contour_arc_clusters?: ContourArcCluster[];
  /** Per-loop ring-fit records (V4.24 ringfit): one record per
   * pocket outline, in classifier order — the geometry the
   * estimator needs to price the bottom-level flat per loop
   * instead of charging the merged ring-0 sum once. Emitted
   * on pocket layers and, since v426helicalunequal, on
   * THROUGH_CUT layers (one record per wire: perim + shrink,
   * no start — estProfile prices the later-level helical
   * delta and estFinish (v426helicalunequalfinish) the finish
   * helical term as per-loop hypot sums instead of
   * even-splitting the merged contour, and estProfile's
   * tabbed block distributes tabs over the same per-loop
   * contours (v426tabbedperloopperim)); an absent field means the layer
   * predates the records, and the estimator falls back to the
   * merged tail / even split. `collapse_mm` is the largest wall offset at
   * which this loop still forms a ring (bisection on the
   * generator's own offsetLoop, rounded UP to 3 dp — rounding
   * down could skip a ring-forming loop); a loop whose
   * collapse is at or below the plan's wall offset has no
   * ring 0 and contributes no flat. Each record also carries
   * the loop's DESIGN start (`start_mm`, V4.16 pocket start_mm
   * port) when known; the estimator prices the inter-loop
   * rapids from the cutting loops' starts. */
  loop_rings?: LoopRingFit[];
  /** Horizontal-edge Ys (V4.16 facing-edgeYs): the Y coordinates
   * of the outline's horizontal line segments, as the classifier
   * found them in the profile segs — the same collection the
   * generator runs in facingRaster (toolpaths.ts): a line seg
   * with |p1.y - p2.y| < 1e-9, rounded to 1e-6, deduped. The
   * facing estimator needs them to price the edgeYs inset lines
   * (ey ± toolR) it cannot see from area/perimeter/bbox alone.
   * Emitted ONLY when non-empty (the V4.17 conditional-emission
   * pattern) — an absent field means no horizontal edges, so the
   * estimator prices the grid+boundary lines only. The 6 dp
   * record shifts unrounded in layout on facing/profile
   * layers (V4.26 facinganchor3dp; it re-rounded to 3 dp
   * before). Emitted on
   * the profile est as well as the facing est (the facing fix-up
   * copies the profile est for an appended facing layer, so the
   * field must ride along — the B16 area_mm2 pattern). */
  edge_ys_mm?: number[];
  /** Island count (V4.23): the number of rib/boss islands rising
   * above this pocket's floor, as the classifier found them.
   * Emitted ONLY when nonzero (the V4.17 conditional-emission
   * pattern) — an absent field means no islands, so the
   * estimator's else-branch span guards read it as 0. The
   * estimator must not price an inter-ring span/feed for an
   * island pocket: its rings clip into runs re-entered from
   * clearance and are never dropped. */
  island_count?: number;
  /** Per-island records (V4.24 slice 8): the geometry the
   * island-branch estimator needs to price the clipped rings
   * and the island contours, in inner-wire order (V3's
   * `islands` shape, step_to_vcarve.py). `outward_mm` is the
   * unit outward normal at the island loop's start — the
   * generator offsets the island contour from the start along
   * it. Emitted ONLY when island_count is nonzero; a pocket
   * with islands but no records falls back to the MRR.
   * Type-only in M1; the classifier emits them in M2. */
  /** Null is the merge tombstone (v426windingtombstone):
   * a hostile/incomplete merge side proved the merged
   * list unknown — consumers refuse, never subset-price,
   * and no later merge/post-hoc append resurrects it. */
  islands?: IslandRecord[] | null;
  /** Outer loop start + winding (V4.24 slice 8): the outer
   * loop's first vertex and its winding, which the island
   * model needs for the ring starts (rings start on the first
   * vertex's bisector ray, shifted inward). Emitted ONLY on
   * island pockets. Type-only in M1; the classifier emits
   * them in M2.
   *
   * The same field carries the E3 entry anchor (V4.24 E3
   * entry/exit redesign) on profile and facing layers: the
   * design loop's farthest point (profile, profileFarthestMm)
   * or the design loop's start (facing, loopStartMm). The
   * meanings do not collide — a layer is one operation, and
   * the island use is pocket-only. The layout translation
   * shifts `start_mm` into sheet frame on every layer that
   * carries it. On facing layers the anchor trio
   * (start/outward/offset) and bbox_mm are exact/unrounded
   * (V4.26 facinganchor3dp, like facing_outlines_mm; the
   * profile est's bbox_mm + facing_* anchors likewise) —
   * at 3 dp the anchor-only raster line count flips on
   * general coordinates. Profile/pocket/island anchors are
   * exact/unrounded too (V4.26
   * profilepocketislandanchor3dp: the filled corner gate
   * and coincident-loop equality flip at 3 dp); old 3 dp
   * records price as before.
   *
   * Null is the pocket-island merge tombstone
   * (v426startmmresurrect): island pockets sharing the
   * layer disagreed on the outer start, or a merge side
   * was hostile/incomplete — the common start is proven
   * unknown, consumers refuse null exactly as absent,
   * layout stands it untranslated, and no later pocket
   * or merge side resurrects a subset start. Profile/
   * facing anchors (start+outward pair, first contour)
   * never tombstone: a differing incoming anchor is the
   * second contour, expected. */
  start_mm?: [number, number] | null;
  /** Unit outward normal at `start_mm` (V4.24 E3 entry/exit
   * redesign): the direction from the loop centroid to the
   * farthest point (profile) or the loop's outward normal at
   * its start (facing). E3 reads the pair to price the
   * entry's entry/exit; a direction, so the layout
   * translation does NOT move it. Absent when the anchor
   * cannot be determined (E3 falls back to the centroid). */
  outward_mm?: [number, number];
  /** Offset direction vector at `start_mm` (V4.26 exitanchor,
   * facing layers): v = fac*bisector (loopOffsetDirMm), so
   * the facing contour starts at start_mm - toolR*v (the
   * miter point), not start_mm - toolR*outward_mm. A
   * direction — layout does not move it. Absent on old
   * estimates (E3 falls back to outward_mm). */
  offset_mm?: [number, number];
  /** The facing entry anchor carried on the PROFILE est
   * (V4.26 exitanchor): the design loop's start + offset
   * direction + outward normal, so fixFacingLayers can copy
   * them onto an appended facing layer (the B16 edge_ys
   * pattern) instead of E3 pricing that facing from its
   * centroid (measured entry error 13.7-52.8 mm). The layout
   * translation shifts `facing_start_mm` into sheet frame;
   * the directions do not move. */
  facing_start_mm?: [number, number];
  facing_offset_mm?: [number, number];
  facing_outward_mm?: [number, number];
  /** The facing outline(s) (V4.26 facingexitchord): one seg
   * list per outer loop, in classifier order — the geometry
   * E3 needs to price the facing EXIT at the flown last
   * raster run end (serpentine parity over lines that
   * actually have runs, snapped chord ends) instead of the
   * bbox chord/parity approximation (measured exit error
   * 42.716 mm container / 19.196 real P02 / 24.990 eight
   * P04). Emitted on the facing est and the profile est
   * (the B16 edge_ys pattern — fixFacingLayers copies it to
   * an appended facing); merged layers concatenate per
   * outline, a merge side without the field drops the key
   * (merged outlines unknown). The layout translation
   * shifts line endpoints and arc centres into sheet frame;
   * angles/radius do not move. Absent on old estimates (E3
   * keeps the chord/parity price). Outer loops only — no
   * island outlines: no producer emits an island-bearing
   * facing (v426facingisland decision record in toolplan.ts
   * facingContourStart; characterised in facing_island.test.ts).
   * List order is the generator's outer order by
   * construction (single-outline producer; merge
   * concatenation follows the DXF segment order) — the
   * v426facingmergedorder decision record, same site;
   * characterised in facing_merged_order.test.ts. */
  facing_outlines_mm?: FacingSegTuple[][];
  /** The part's outer outline (v426outlinethread): one inner
   * array of OutlineSegRecords per outline loop, emitted by
   * the classifier on the outer PROFILE_THRU est only (the
   * facing est does not carry it — fixFacingLayers copies
   * fields explicitly). The planner builds neighbour
   * keep-outs from every other part's outline_segs and
   * prices the capped lead-in length capLeadIn flies, in
   * estProfile and entryExit together; without it (stored /
   * old layers) the full ramp stands — the bbox rect is
   * never priced. The layout translation shifts the
   * coordinates into sheet frame; radii/angles do not move.
   * Merge concatenates loops, and a merge side without the
   * field drops it (an incomplete union would under-cap).
   * estProfile also offsets a complete multi-loop record
   * itself to prove coincident bottom starts in both
   * traversal directions and subtract the skipped
   * reposition (v426coincidentstartsubtract); incomplete /
   * hostile / tie-fragile records price nominal. */
  outline_segs?: OutlineSegRecord[][];
  /** Through-cut wire outlines for lobe-split pricing
   * (v426tabbedlobesplit + v426tabbedlobeentry,
   * tabbedbottom §4.3/§4.1): one entry per through-cut
   * wire in wire order, positionally against loop_count —
   * the wire's OutlineSegRecords when the wire PINCHES
   * (narrowest passage under its bbox min dimension, so
   * an inward offset can split into lobes the generator
   * flies as separate contours), else null (a plain wire
   * flies one contour). Emitted only on a pinched wire's
   * est; merge pads a missing side with nulls per wire
   * (missing = unpinched), and drops the field when a
   * side's wire count is unknown. The estimator offsets a
   * recorded wire at wallOff (offsetLoopAll, the
   * generator's own lobes): tab distribution reads the
   * flown contour list whenever the record is complete
   * (single-lobe/vanished-wire cases included), while
   * entry plunges, rapids, helical hypot and the bottom
   * reposition price the flown contours only when a
   * split actually occurs (flown > wires, every wire
   * surviving — a vanished wire is offsetfailedwire's
   * form); absent/incomplete/bogus records price the
   * loop_count/even-split forms byte-identical. Layout
   * translates the records into sheet frame like
   * outline_segs. */
  /** Piecewise placed-0 first-segment record
   * (v426firstsegpiecewise, tabbedfirstseg \u00a74.2 +
   * grainfirstseg \u00a74.2): pieces [dLo, dHi, a, b] --
   * the generator's first bottom-traversal segment length
   * on a SINGLE contour is seg = a + b*d for offset
   * distance d in [dLo, dHi] (d = through wallOff / outer
   * toolR + allowance), the climb-default traversal.
   * seg(d) is linear within a regime but breaks where the
   * regime changes (through rounded rect: constant 30
   * until corner arcs vanish at d > r, then 40 - 2d), so
   * a single [a, b, dMax] window (first_seg_mm,
   * v426tabbedfirstseg) caps early on those shapes and
   * the estimator prices the tabThick/feed bound at
   * production radii; the piecewise record carries each
   * verified regime as its own piece. A degenerate piece
   * [d, d, seg, 0] is a point knot: the outer farthest-
   * point selection jumps in narrow d bands (outer
   * rounded rect 40x20 r5 climb seg 9.988 at d = 3.175
   * vs the regime line's 2.854), and a sampled jump is
   * recorded exactly at its sample d, priced ahead of
   * any interval piece covering it. In a gap between
   * pieces, absent, or hostile the bound stands, never
   * invented. Emitted on PROFILE_THRU and THROUGH_CUT
   * ests; a merge drops it (multi-contour placed-0 loops
   * fly flat exact). Layout translation does not move it
   * (a length form). Composition: at the stack merge the
   * single-window first_seg_mm stays as the fallback
   * between this record and the bound. */
  first_seg_pw_mm?: [number, number, number, number][];
  /** The piecewise record for the REVERSED traversal
   * (v426firstsegpiecewise): same piece form, measured
   * on the flipped contour (through inward reversed,
   * outer outward unreversed + farthest rotation) the
   * generator flies when the loop flips from the climb
   * default -- conventional layer default or
   * grain-aligned (loop_long_axis == sheet grain,
   * decideLoopCutDirection). Priced only when flipped;
   * a stored rev record without loop_long_axis never
   * invents a grain flip (bound stands), while a
   * conventional default still prices it. Merge drops
   * it with first_seg_pw_mm; composition keeps
   * first_seg_rev_mm (v426grainfirstseg) as fallback. */
  first_seg_rev_pw_mm?: [number, number, number, number][];
  /** The loop's bbox long axis (v426firstsegpiecewise;
   * same field/semantics as v426grainfirstseg): "x" |
   * "y", absent when (near-)square (no long axis, never
   * grain-flipped) or unmeasured. The estimator mirrors
   * decideLoopCutDirection with it + the settings'
   * grain_direction. Classify frame = final rotated
   * frame; layout translates only, so it stays valid.
   * Merge drops it (a union's axis is not a wire's). */
  loop_long_axis?: "x" | "y";
  /** Through-cut wire outlines for lobe-split tab pricing
   * (v426tabbedlobesplit, tabbedbottom §4.3): one entry
   * per through-cut wire in wire order, positionally
   * against loop_count — the wire's OutlineSegRecords
   * when the wire PINCHES (narrowest passage under its
   * bbox min dimension, so an inward offset can split
   * into lobes the generator distributes tabs over),
   * else null (a plain wire flies one contour). Emitted
   * only on a pinched wire's est; merge pads a missing
   * side with nulls per wire (missing = unpinched), and
   * drops the field when a side's wire count is unknown.
   * The estimator offsets a recorded wire at wallOff
   * (offsetLoopAll, the generator's own lobes) and
   * distributes tabs over the flown contour perimeters;
   * absent/incomplete/bogus records price the even-split
   * form byte-identical. Layout translates the records
   * into sheet frame like outline_segs. */
  loop_outlines?: (OutlineSegRecord[] | null)[];
  /** Per-contour lead-in anchors (v426outlinemultiloopcap):
   * one [x, y, ux, uy] record per outer outline loop, in
   * outline_segs order — the design loop's farthest point +
   * outward unit (profileFarthestMm), the same anchor
   * start_mm/outward_mm carry for the first loop. Emitted by
   * the classifier on the outer PROFILE_THRU est only (the
   * facing est does not carry it). A merged multi-loop
   * profile's per-contour lead-in caps are not derivable
   * from the one start_mm anchor; the planner caps each
   * contour from its own anchor against the neighbour
   * outlines and prices the sum (estProfile) with the first
   * contour's cap at the entry (entryExit); entryExit also
   * prices the merged exit from the LAST anchor when the
   * set is proven complete (v426mergedanchorexact — the
   * scalar start_mm/outward_mm are first-side only). Merge
   * concatenates, and a merge side without the field drops
   * it (an incomplete anchor set prices the full ramp, like
   * outline_segs). The layout translation shifts x/y into
   * sheet frame; the outward unit does not move. Absent on
   * stored/old layers: full ramp, byte-identical. */
  profile_anchors?: [number, number, number, number][];
  /** Placed-0 first-segment record (v426tabbedfirstseg,
   * tabbedplaced0 §4.1): [a, b, dMax] — the generator's
   * first bottom-traversal segment length on a SINGLE
   * contour is seg = a + b*d for offset distance d in
   * (0, dMax], where d is the through-cut wall offset
   * (toolR + allowance - overcut - centreline nudge) or
   * the outer offset (toolR + allowance). A single contour
   * placing no tab flies that segment diagonal from
   * tabHeight to zBot, extra hypot(seg, tabThick) - seg at
   * feed; without the record estProfile prices the bound
   * tabThick/feed, which over-prices by up to the whole
   * bound on a large contour (count-0 100x8 slot: seg
   * 93.650, true extra 0.000178 s vs bound 0.033333 s at
   * feed 30). The form is linear in d within a regime
   * (rect 8x8 through: 8 - 2d; outer rect: a join-arc
   * remainder 0.873d; circle: 2*pi*(r -/+ d)) and breaks
   * where the offset regime changes (an arc vanishing, the
   * farthest point jumping corners), so the classifier
   * measures it on the generator's own contour
   * construction and caps dMax at the last verified
   * sample; outside the window, absent, or implausible
   * (stored/hand records) the bound stands, never
   * invented. Emitted on PROFILE_THRU and THROUGH_CUT
   * ests; a merge drops it (a merged layer is
   * multi-contour, where placed-0 loops fly flat exact).
   * Layout translation does not move it (a length form). */
  first_seg_mm?: [number, number, number];
  /** Reversed-traversal first-segment record
   * (v426grainfirstseg, tabbedfirstseg §4.1): [a, b, dMax]
   * — seg = a + b*d is the generator's first bottom segment
   * when the loop flies REVERSED from the climb default
   * (grain-aligned conventional, or a conventional layer
   * default), for offset distance d in (0, dMax]. The climb
   * record (first_seg_mm, v426tabbedfirstseg) measures the
   * climb contour; a flipped loop flies the reversed first
   * segment instead (through 40x8: climb seg 33.650 vs
   * reversed 1.650 at d = 3.175 — pricing the climb seg
   * under-prices the placed-0 diagonal by 0.0088 s at feed
   * 30, thick 1). Absent / hostile / out-of-window, the
   * bound tabThick/feed stands. Merge drops it (merged =
   * multi-contour, placed-0 flat exact). */
  first_seg_rev_mm?: [number, number, number];
  /** The single loop's long axis (v426grainfirstseg):
   * "x" | "y" from the design bbox with the generator's
   * 0.05 mm square tolerance (decideLoopCutDirection);
   * absent when (near-)square or unknown. With the sheet
   * grain in the planner settings the estimator mirrors
   * the generator's flip decision (grain-aligned =>
   * conventional/reversed). Classify frame is the final
   * rotated frame (pack rotation precedes classification),
   * layout only translates. Merge drops it. */
  /** Exact entry/exit points (V4.24 E3 entry/exit redesign):
   * the entry's first and last move, in sheet frame. Set
   * ONLY by a producer that knows the exact points (the
   * vcarve fixture script, from the F12 stats); E3 reads
   * them in preference to every anchor. Real vcarve layers
   * do not carry them yet and fall back to the centroid
   * (follow-up (e) — real-layer stats emission). A merge
   * keeps the first side's entry_mm and folds exit_mm to
   * the last side's (v426mergedanchorexact); a side
   * without a proven exit deletes exit_mm rather than
   * keeping the first side's as the merged exit
   * (v426windingtombstone). */
  entry_mm?: [number, number];
  exit_mm?: [number, number];
  /** Null is the merge tombstone (v426windingtombstone):
   * merged sides disagreed or a side was hostile — the
   * island branch's presence guard refuses null exactly
   * as absent, and no later side resurrects a value. */
  winding_ccw?: boolean | null;
  /** Child pocket outlines nested inside an island (V4.24
   * slice 8): a child pocket re-opens the cut region inside
   * the island, and the generator cuts its rings as a second
   * ring set in this layer — the island model prices them
   * with the outer set. One record per child outer, in the
   * order the classifier found them. Emitted ONLY when a
   * child exists. Type-only in M1; the classifier emits them
   * in M2. */
  /** Null is the merge tombstone (v426windingtombstone),
   * like islands: a hostile merge side proved the merged
   * child set unknown; the whole-entry guard refuses. */
  child_outers?: ChildOuterRecord[] | null;
  /** Corner interior angles, degrees, wire order (V4.23): the
   * classifier does not emit this yet (parity: the reference
   * manifests predate the field) — the estimator's ring feed
   * factor reads it when present and falls back to 1.0 without
   * it. The first vertex's angle is the LAST entry (angles[i]
   * is the vertex after segment i). */
  corner_angles_deg?: number[];
  /** Bay outer record (v426bayclipmirror, clipringgapchord
   * §4.3): [side, centreOffset_mm, radius_mm] when the
   * pocket outline is exactly a rectangle with one
   * semicircular bay bulging out of one edge (side 0=N,
   * 1=E, 2=S, 3=W; centreOffset from the bbox min along
   * the bay edge's axis, so the record is translation-
   * invariant and layout does not move it). The island-
   * branch estimator prices the generator's bay rings
   * (mouth join arcs, gap chord at offset >= radius)
   * clipped against the island; without the record the
   * bay form is not provable from bbox/perimeter alone
   * (the bay centre is unrecorded) and the layer keeps
   * the MRR fallback. Emitted only for the exact form;
   * a merged layer drops it (single-loop admission). */
  bay_outer_mm?: [number, number, number];
  /** Largest inscribed circle radius (mm) of the pocket outline —
   * the ring-forming width (V4.24 inradius slice, V3's
   * `inradius_mm`): the generator's ring at wall offset `d`
   * exists iff inradius > d. Type-only in M1; the classifier
   * emits it in M2 (triangle analytic, else a 0.1 mm grid under
   * V3's small-non-rectangular gate), folded by min on merge. */
  inradius_mm?: number;
  /** V-carve layer only (V4.16): the V-bit's included angle and
   * diameter, in degrees and mm. The classifier emits them on
   * a detected tapered-wall pocket (v428vcarvedetect: angle
   * from the measured wall, dia sized so hMax is the modelled
   * floor); a hand-built job carries them too, as the fixture
   * slice does. The bit is part of the design — the planner
   * takes it from here (the drill precedent: hole_dia_mm ->
   * drill tool), never a default. */
  vbit_angle_deg?: number;
  vbit_dia_mm?: number;
  /** Modeled edge chamfer (v428chamferdetect): present
   * only on a CHAMFER layer the opt-in classifier emitted.
   * width/height are the measured chamfer (horizontal
   * inset from the wall / vertical drop from the top
   * face); face_angle_from_vertical_deg is atan(width/
   * height); included_angle_deg is twice that (the V-bit
   * included angle that matches); tip_margin_mm is how
   * far below the chamfer bottom the bit tip flies;
   * contour_source names where the layer contour came
   * from (the edge face's outer wire); edge names which
   * edge ("bottom" flies only in the side-B setup,
   * v428chamfersideb; absent on pre-slice records = top);
   * tool_source names
   * where the bit data came from (config / tool crib —
   * never invented). The layer contour is the chamfer's
   * TOP edge; the wall outline is that contour expanded
   * by width_mm. Absent on every other layer. */
  chamfer_edge?: {
    width_mm: number;
    height_mm: number;
    face_angle_from_vertical_deg: number;
    included_angle_deg: number;
    tip_margin_mm: number;
    contour_source: string;
    tool_source: string;
    edge?: "top" | "bottom";
    /** Circular ring only (v428circularchamfer): "outer"
     * = disc/boss top ring, layer contour is the top
     * circle inside the wall radius, V-bit axis offsets
     * outward; "pocket" = circular pocket rim, contour
     * is the top opening outside the pocket wall radius,
     * axis offsets inward. centre_mm is the ring axis;
     * contour/wall radii are the measured cone radii.
     * Absent on a straight edge chamfer. */
    ring?: "outer" | "pocket";
    centre_mm?: [number, number];
    contour_radius_mm?: number;
    wall_radius_mm?: number;
    /** Partial span only (v428partialarcchamfer): the
     * measured chamfered portion of the edge — straight
     * segment endpoints + outward normal, or arc
     * endpoints + start/end/sweep angles — with the
     * termination kind per endpoint. The layer contour
     * is the full top contour; the generator flies the
     * V-bit axis over exactly this span with feathered
     * entry/exit, never extended past the endpoints.
     * Absent on a full-edge/full-ring chamfer. */
    partial?: PartialChamferSpan;
  };
  /** Modeled hole countersink (v428countersinkfly):
   * present only on a COUNTERSINK layer the opt-in
   * classifier emitted. hole_dia_mm is the coaxial
   * cylindrical hole, top_dia_mm the cone opening at
   * the top face, depth_mm the cone's vertical span,
   * included_angle_deg twice the cone semi-angle (the
   * V-bit included angle that matches), apex_depth_mm
   * how far below the top face the bit tip flies (the
   * cone apex on the hole axis), tool_source where the
   * bit data came from (config / tool crib — never
   * invented). The layer loops are the cone top
   * circles; centres are the hole axes. Absent on
   * every other layer. */
  countersink?: {
    hole_dia_mm: number;
    top_dia_mm: number;
    depth_mm: number;
    included_angle_deg: number;
    apex_depth_mm: number;
    tool_source: string;
    /** Opening face (v428bottomcountersink): absent =
     * top face; "bottom" flies only in the side-B flip
     * setup; "pocket_floor" opens in the pocket floor at
     * opening_z_mm (layer start_depth = pocket depth);
     * "bottom_pocket_floor" (v428bottompocketthread)
     * opens in a bottom pocket floor at opening_z_mm
     * and flies only side B (start_depth = pocket
     * depth from the bottom face). */
    edge?: "bottom" | "pocket_floor" | "bottom_pocket_floor";
    opening_z_mm?: number;
  };
  /** Modeled edge roundover (v428roundoverfly top
   * outer, v428bottomedgesideb bottom outer,
   * v428pocketholeroundover pocket-top/hole-edge):
   * present only on a ROUNDOVER layer the opt-in
   * classifier emitted. radius_mm is the measured
   * uniform fillet radius; ball_dia_mm the recorded
   * ball-nose (config / tool crib — never invented);
   * scallop_mm the named cusp target the pass count
   * is priced from; passes the ball-nose contour
   * levels on the arc centre locus (phi 0..90 deg,
   * roundoverPassCount); stepover_mm the resulting
   * arc step between passes; contour_source names
   * where the layer contour came from (the edge
   * face's outer wire, or the top face inner wire
   * opening for an internal edge); tool_source where
   * the ball data came from; edge names which edge
   * ("bottom" flies only in the side-B setup;
   * "pocket_top"/"hole" are internal top edges whose
   * passes offset inward from the opening contour;
   * "bottom_pocket_top"/"bottom_hole" are the bottom
   * internal edges (v428bottominternalroundover),
   * flown only side B, passes inward from the
   * bottom-face opening, ball-nose or radius-bit;
   * "pocket_floor" is the concave floor-fillet ring
   * (contour = pocket wall, passes inset from it, layer
   * z_top = floor+R, tip reaches the floor);
   * "island_top" is the convex island/boss-top ring
   * inside a pocket (contour = island top outline,
   * passes offset outward into the pocket air);
   * "island_base" is the concave island/boss-base ring
   * where the island wall meets the pocket floor
   * (contour = island wall, passes offset outward from
   * it on the concave locus, layer z_top = floor+R,
   * tip reaches the floor; depth_mm = island height,
   * clearance_mm = run to the pocket wall / opposite
   * fillet tangent / neighbour island);
   * absent on pre-slice records = top). The layer
   * contour is the roundover's edge-face outline;
   * the wall outline is that contour expanded by
   * radius_mm (outer) or shrunk by radius_mm
   * (internal). Internal only: depth_mm is the
   * measured pocket/hole depth from the top face
   * (the groove floor check), clearance_mm the
   * measured interior width / hole diameter (the
   * opposite-wall groove check), through marks a
   * thru hole (no floor for the groove to reach).
   * Absent on every other layer. */
  roundover?: {
    radius_mm: number;
    /** Ball route only (absent on the radius-bit route,
     * v428radiusbitroute). */
    ball_dia_mm?: number;
    scallop_mm: number;
    passes: number;
    stepover_mm: number;
    contour_source: string;
    tool_source: string;
    edge?: "top" | "bottom" | "pocket_top" | "hole" |
      "bottom_pocket_top" | "bottom_hole" | "pocket_floor" | "island_top" | "island_base";
    depth_mm?: number;
    clearance_mm?: number;
    through?: boolean;
    /** Route flown; absent = "ball-nose" (pre-slice
     * records). "radius-bit" = one form-tool contour
     * pass (passes 1, scallop/stepover 0) with the
     * recorded bit below. */
    route?: "ball-nose" | "radius-bit";
    /** Recorded radius bit (radius-bit route): form
     * radius + major diameter from config / tool crib,
     * never invented. */
    radius_bit?: { radius_mm: number; dia_mm: number };
    /** Match tolerance the bit was selected under
     * (radius-bit route; the generator/sim refuse a
     * record whose bit radius differs from radius_mm
     * by more). */
    radius_tolerance_mm?: number;
    /** Priced route comparison (present when both
     * routes were priced or a preference was named):
     * cutting-length/feed estimates in seconds. */
    route_choice?: {
      ball_passes?: number;
      ball_est_seconds?: number;
      radius_bit_est_seconds?: number;
      prefer?: "radius-bit" | "ball-nose";
    };
    /** Partial internal span (v428partialinternal-
     * roundover top, v428bottompartialinternal bottom):
     * present only when the measured pocket-top/hole-edge
     * fillet runs part of the ring (bottom spans fly
     * side B only, mirrored through the flip datum).
     * The span record (straight endpoints+inward normal
     * or arc centre/radii/angles/sweep, terminations)
     * is the single definition classifier, generator,
     * geometry plausibility and sim validate; passes fly
     * exactly it, feathered, never the sharp remainder.
     * Ball-nose only. Absent = full ring. */
    partial?: PartialRoundoverSpan;
  };
  /** V-carve inlay pair (v428inlaypair): present only on the
   * paired female/male layers an opt-in config
   * vcarve.inlay produced. role names the side; the male is
   * declared separate plug stock (sim-verify excludes its
   * ops from the female stock sim by this record, counted
   * by name). proud_mm = start_depth_mm -
   * glue_gap_mm/tan(wall angle): how proud the plug seats
   * before sanding flush (the same amount of glue space
   * under the plug flat). Absent on every unpaired layer —
   * byte-identical. */
  inlay_pair?: {
    role: "female" | "male";
    glue_gap_mm: number;
    start_depth_mm: number;
    plug_stock_mm: number;
    pocket_depth_mm: number;
    proud_mm: number;
  };
  /** Dogbone/T-bone inside-corner census
   * (v428dogbonerelief): present only on a pocket/profile
   * layer the opt-in classifier measured — sharp inside
   * corners (point, wall directions, void angle, depth,
   * neighbour clearance + clipped neighbour geometry,
   * modeled fillet radius when present) and corners
   * excluded by name. The planner sizes relief from its
   * planned tool against this census; generator/sim
   * validate the plan record back against it. Absent on
   * every layer when the opt-in is off (byte-identical). */
  dogbone?: DogboneCensus;
  /** Internal thread milling (v428threadmilling top,
   * v428bottomthreadmilling bottom): present only on a
   * THREAD layer the opt-in classifier emitted —
   * measured hole (dia/kind/depth), named thread
   * (major/pitch/minor), thread start/depth/turns, and
   * the recorded config/crib thread mill (dia/pitch/
   * reach/source, never invented); a bottom record
   * carries edge="bottom" + handedness="right" +
   * opening_z_mm and flies only side-B. The layer loops
   * are the major-diameter circles; centres are the
   * hole axes. Absent on every other layer. */
  thread_milling?: ThreadMillingRecord;
  /** Modeled keyhole hanging slot (v428keyholeslot):
   * present only on a KEYHOLE layer the opt-in
   * classifier emitted — measured entry/slot/lip/
   * undercut/floor and the recorded config/crib
   * keyhole bit (cutter/neck/height, never invented);
   * a bottom record carries edge="bottom" +
   * opening_z_mm and flies only side-B. The layer
   * loops are the undercut capsule outline; centres
   * are the entry centres. Absent on every other
   * layer. */
  keyhole?: KeyholeSlotRecord;
  /** Modeled T-slot groove (v428tslotgroove):
   * present only on a TSLOT layer the opt-in
   * classifier emitted — measured entry widening/
   * slot/lips/undercut/floor and the recorded
   * config/crib T-slot bit (cutter/neck/height,
   * never invented); a bottom record carries
   * edge="bottom" + opening_z_mm and flies only
   * side-B. The layer loops are the undercut capsule
   * outline; centres are the entry centres. Absent
   * on every other layer. */
  tslot?: TslotGrooveRecord;
  /** Modeled dovetail groove (v428dovetailgroove):
   * present only on a DOVETAIL layer the opt-in
   * classifier emitted — measured entry widening/open
   * end, opening/floor widths, wall angle, depth and
   * the recorded config/crib dovetail bit (cutter dia/
   * angle/height, never invented); a bottom record
   * carries edge="bottom" + opening_z_mm and flies
   * only side-B. The layer loops are the floor capsule
   * outline; centres are the entry centres. Absent on
   * every other layer. */
  dovetail?: DovetailGrooveRecord;
  /** Modeled fluting groove (v428flutinggroove):
   * present only on a FLUTING layer the opt-in
   * classifier emitted — measured centreline/endpoints,
   * channel radius/width/depth, end form and the
   * recorded config/crib core-box bit radius (never
   * invented, ball-nose never substituted); a bottom
   * record carries edge="bottom" + opening_z_mm and
   * flies only side-B. The layer loops are the opening
   * capsule outline; centres are the start centres.
   * Absent on every other layer. */
  fluting?: FlutingGrooveRecord;
  /** Modeled dado/housing groove (v428dadoedge):
   * present only on a DADO layer the opt-in classifier
   * emitted — measured span/terminations, width/depth,
   * corner radius, mating clearance (when measured)
   * and the recorded config/crib endmill dia (never
   * invented); a bottom record carries edge="bottom"
   * + opening_z_mm and flies only side-B. The layer
   * loops are the groove rectangle outline; centres
   * are the groove centres. Absent elsewhere. */
  dado?: DadoGrooveRecord;
  /** Modeled closed mortise (v428mortiseedge):
   * present only on a MORTISE layer the opt-in
   * classifier emitted — measured span/width/depth/size class,
   * corner radius, biscuit clearances (when
   * measured) and the recorded config/crib endmill dia
   * (never invented); a bottom record carries
   * edge="bottom" + opening_z_mm and flies only
   * side-B. The layer loops are the mortise rectangle
   * outline; centres are the mortise centres. Absent
   * elsewhere. */
  mortise?: MortiseEdgeRecord;
  /** Modeled tenon (v428tenonedge): present only on
   * a TENON layer the opt-in classifier emitted —
   * measured shoulder/tip, length/width/thickness,
   * cheek depth(s), side shoulders, mating mortise
   * clearances (when measured) and the recorded
   * config/crib endmill dia (never invented); a
   * bottom-cheek record carries edge="bottom" and
   * flies only side-B. The layer loops are the cheek
   * rectangle outline; centres are the cheek centres.
   * Absent elsewhere. */
  tenon?: TenonEdgeRecord;
  /** Modeled biscuit slot (v428biscuitslot):
   * present only on a BISCUIT layer the opt-in
   * classifier emitted — measured length/width/depth,
   * corner radius, mating tenon clearances (when
   * measured) and the recorded config/crib endmill dia
   * (never invented); a bottom record carries
   * edge="bottom" + opening_z_mm and flies only
   * side-B. The layer loops are the biscuit slot rectangle
   * outline; centres are the slot centres. Absent
   * elsewhere. */
  biscuit?: BiscuitSlotRecord;
  /** Modeled pocket-screw slot (v428pocketscrew):
   * present only on a POCKETSCREW layer the opt-in
   * classifier emitted — measured entry/seat/exit,
   * head/pilot dims, implied screw angle, corner
   * radius, screw clearances (when measured) and the
   * recorded config/crib endmill dia (never invented);
   * a bottom record carries edge="bottom" +
   * opening_z_mm and flies only side-B. The layer
   * loops are the stepped slot outline; centres are
   * the seat centres. Absent elsewhere. */
  pocketscrew?: PocketScrewRecord;
  /** Modeled hinge cup (v428hingecup): present only
   * on a HINGECUP layer the opt-in classifier emitted
   * — measured centre/dia/depth, edge distance/land,
   * pilot pattern, seat clearances (when measured)
   * and the recorded config/crib endmill dia (never
   * invented); a bottom record carries edge="bottom"
   * + opening_z_mm and flies only side-B. The layer
   * loop is the cup circle; centres are the cup
   * centres. Absent elsewhere. */
  hingecup?: HingeCupRecord;
  /** Modeled cam lock (v428camlock): present only
   * on a CAMLOCK layer the opt-in classifier emitted
   * — measured centre/dia/depth, edge distance/land,
   * bolt pattern, seat clearances (when measured)
   * and the recorded config/crib endmill dia (never
   * invented); a bottom record carries edge="bottom"
   * + opening_z_mm and flies only side-B. The layer
   * loop is the housing circle; centres are the housing
   * centres. Absent elsewhere. */
  camlock?: CamLockRecord;
  /** Modeled shelf-pin row (v428shelfpin): present
   * only on a SHELFPIN layer the opt-in classifier
   * emitted — measured centres/dia/depth, pitch/dev/
   * straightness, edge distance/land, pin fit
   * clearances (when measured) and the recorded
   * config/crib exact-dia tool (never invented); a
   * bottom record carries edge="bottom" +
   * opening_z_mm and flies only side-B. The layer
   * loops are the hole circles; centres are the hole
   * centres. Absent elsewhere. */
  shelfpin?: ShelfPinRecord;
  /** Modeled fold V-groove (v428foldvgroove): present
   * only on a FOLDVGROOVE layer the opt-in classifier
   * emitted — measured apex span/endpoints, opening
   * width/depth, included angle, thickness, hinge
   * skin, fold clearance (when measured) and the
   * recorded config/crib V-bit (never invented); a
   * bottom record carries edge="bottom" +
   * opening_z_mm and flies only side-B. The layer loop
   * is the opening band; centre is the apex start.
   * Absent elsewhere. */
  foldvgroove?: FoldVgrooveRecord;
  /** Modeled vent slot array (v428ventslot): present
   * only on a VENTSLOT layer the opt-in classifier
   * emitted — measured centres/length/width/depth,
   * pitch/dev/alignment, land/edge land, open area +
   * panel ratio, airflow ratio (when measured) and
   * the recorded config/crib endmill (never invented);
   * a bottom record carries edge="bottom" +
   * opening_z_mm and flies only side-B. The layer
   * loops are the slot capsules; centres are the slot
   * centres. Absent elsewhere. */
  ventslot?: VentSlotRecord;
  /** Modeled O-ring groove (v428orringgroove):
   * present only on an ORRINGGROOVE layer the opt-in
   * classifier emitted — measured centre, inner/outer
   * radii, width/depth, floor area, edge/bore lands,
   * seat squeeze/clearance/stretch (when measured)
   * and the recorded config/crib endmill (never
   * invented); a bottom record carries edge="bottom"
   * + opening_z_mm and flies only side-B. The layer
   * loop is the outer groove circle; centres are the
   * groove centre. Absent elsewhere. */
  orringgroove?: OrringGrooveRecord;
  /** Modeled kerf-bend living hinge (v428kerfbend):
   * present only on a KERFBEND layer the opt-in
   * classifier emitted — measured centres/length/
   * width/depth/thickness/skin, pitch/dev/alignment,
   * land/edge land, pattern span, bend clearance
   * (when measured) and the recorded config/crib
   * endmill (never invented); a bottom record carries
   * edge="bottom" + opening_z_mm and flies only
   * side-B. The layer loops are the slot capsules;
   * centres are the slot centres. Absent elsewhere. */
  kerfbend?: KerfBendRecord;
  /** Common-line shared edge (v428commonline):
   * present only on a COMMONLINE layer layout emitted
   * under the opt-in — measured shared segment, kerf
   * tool, gap before/after, width/area saving and tab
   * bridges from the placed outlines + recorded
   * tooling (never invented). Absent elsewhere. On a
   * PROFILE layer, commonline_trim_mm instead marks
   * the shared centreline length layout already
   * assigned to the COMMONLINE operation, so the
   * profile generator/pricing never re-fly it. */
  commonline?: CommonLineRecord;
  commonline_trim_mm?: number;
  /** Modeled pencil trace (v428penciltrace): present
   * only on a PENCILTRACE layer the opt-in classifier
   * emitted — measured contact line/fillet radius/
   * depth/opening width/wall angle/edge land, raster
   * vs pencil leftover, and the recorded config/crib
   * ball-nose (never invented); a bottom record
   * carries edge="bottom" + opening_z_mm and flies
   * only side-B. The layer loop is the valley opening
   * rectangle; centre is the contact line midpoint.
   * Absent elsewhere. */
  penciltrace?: PencilTraceRecord;
  /** Modeled waterline (v428waterline): present only
   * on a WATERLINE layer the opt-in classifier
   * emitted — measured centre/opening+floor radii/
   * depth/wall angle/edge land, contour levels/
   * stepdown, waterline vs raster scallop, and the
   * recorded config/crib ball-nose (never invented);
   * a bottom record carries edge="bottom" +
   * opening_z_mm and flies only side-B. The layer
   * loop is the opening circle; centre is the crater
   * axis. Absent elsewhere. */
  waterline?: WaterlineRecord;
  /** Modeled flowline (v428flowline): present only
   * on a FLOWLINE layer the opt-in classifier
   * emitted — measured centreline/radius/depth/
   * boundary span+angle/arc/edge land, flow passes/
   * arc stepover, flowline vs raster scallop, and
   * the recorded config/crib ball-nose (never
   * invented); a bottom record carries
   * edge="bottom" + opening_z_mm and flies only
   * side-B. The layer loop is the trough opening
   * rectangle; centre is the centreline midpoint.
   * Absent elsewhere. */
  flowline?: FlowlineRecord;
  /** Measured peck cycle (v428peckdrill): present only
   * on a PECKDRILL drill layer the opt-in classifier
   * emitted (or a side-B bottom drill layer) — measured
   * dia/depth/ratio, recorded increment/count/retract
   * and recorded config/crib drill (never invented, no
   * bore substitution). Absent elsewhere. */
  peckdrill?: PeckDrillRecord;
  /** Spot drill (v428spotdrill): present only on a
   * SPOTDRILL layer the opt-in classifier emitted
   * (or a side-B bottom spot layer) — measured hole
   * centre/dia/depth, spot dia/depth/ratio/angle and
   * recorded config/crib spot drill (never invented,
   * no endmill/V-bit substitution). Absent elsewhere. */
  spotdrill?: SpotDrillRecord;
  /** Reamer finish (v428reamerfinish): present only
   * on a REAMERFINISH layer the opt-in classifier
   * emitted (or a side-B bottom reamer layer) —
   * measured hole centre/dia/depth, undersize drill
   * dia, radial stock allowance and recorded
   * config/crib reamer (never invented, no
   * endmill/drill substitution). Absent elsewhere. */
  reamerfinish?: ReamerFinishRecord;
  /** Rigid tapping (v428rigidtapping): present only
   * where the opt-in classifier measured a tap-drill
   * hole with a recorded tap — side-B rigid-taps the
   * bottom hole after its tap drill, never an
   * endmill/thread-mill substituted. Absent elsewhere
   * (generic drill byte-identical). */
  rigidtapping?: RigidTappingRecord;
  /** Helical bore (v428helicalbore): present only on
   * a HELICALBORE drill layer the opt-in classifier
   * emitted (or a side-B bottom drill layer) —
   * measured centre/dia/depth/orbit, recorded pitch/
   * revolutions/load/freedom and recorded config/crib
   * endmill (never invented, no drill substitution).
   * Absent elsewhere. */
  helicalbore?: HelicalBoreRecord;
  /** Trochoidal slot (v428trochoidalslot): present
   * only on a TROCHOIDALSLOT pocket layer the opt-in
   * classifier emitted (or a side-B bottom pocket
   * layer) — measured slot width/length/depth, loop
   * radius/pitch/count, radial engagement vs
   * full-width, and recorded config/crib endmill
   * (never invented, no substitution). Absent
   * elsewhere. */
  trochoidalslot?: TrochoidalSlotRecord;
  /** Ramp entry (v428rampentry): present only on a
   * RAMPENTRY pocket layer the opt-in classifier
   * emitted (or a side-B bottom pocket layer) —
   * measured pocket width/length/depth, recorded
   * ramp angle/entry length vs plunge, clearing
   * rings, and recorded config/crib endmill (never
   * invented, no substitution). Absent elsewhere. */
  rampentry?: RampEntryRecord;
  /** Plunge roughing (v428plungeroughing): present
   * only on a PLUNGEROUGHING pocket layer the opt-in
   * classifier emitted (or a side-B bottom pocket
   * layer) — measured pocket width/length/depth,
   * plunge grid pitch/overlap, wall/floor allowance,
   * finish levels/rows, and recorded config/crib
   * endmill (never invented, no substitution).
   * Absent elsewhere. */
  plungeroughing?: PlungeRoughingRecord;
  /** Spiral finish (v428spiralfinish): present only
   * on a SPIRALFINISH pocket layer the opt-in
   * classifier emitted (or a side-B bottom pocket
   * layer) — measured disc centre/radius/depth,
   * turns, spiral-vs-raster scallop/reversals, and
   * recorded config/crib ball-nose or endmill
   * (never invented, no substitution). Absent
   * elsewhere. */
  spiralfinish?: SpiralFinishRecord;
  /** Flatland finish (v428flatlandfinish): present
   * only on a FLATLANDFINISH pocket layer the
   * opt-in classifier emitted (or a side-B bottom
   * pocket layer) — measured terraced flats/Z
   * levels/area, finish stepover vs clearing cusp,
   * wall exclusion, and recorded config/crib
   * ball-nose or endmill (never invented, no
   * substitution). Absent elsewhere. */
  flatlandfinish?: FlatlandFinishRecord;
  /** Profile lead-in/out (v428leadinout): present
   * only on a PROFILE_THRU profile layer the opt-in
   * classifier measured — start point on the longest
   * straight edge, tangent lead radius/angle,
   * overlap, waste reach, tangent deviation vs the
   * generic radial ramp, and recorded config/crib
   * endmill (never invented, no substitution).
   * Absent elsewhere. */
  leadinout?: LeadInOutRecord;
  /** Onion-skin holding (v428onionskin): present
   * only on a PROFILE_THRU profile layer the opt-in
   * classifier measured — perimeter/stock thickness,
   * skin + sever depths, and recorded config/crib
   * endmill (never invented, no substitution). Tabs
   * are replaced, never both. Absent elsewhere. */
  onionskin?: OnionSkinRecord;
  /** Modeled ogee edge (v428ogeeedge): present only
   * on an OGEE layer the opt-in classifier emitted —
   * measured span/terminations, profile width/height,
   * concave+convex radii, inflection, face and the
   * recorded config/crib ogee bit (never invented,
   * roundover/cove bits never substituted); a bottom
   * record carries edge="bottom" + face_z_mm and flies
   * only side-B. The layer loops are the S band
   * outline (wall line to face contour); centres are
   * the span midpoint. Absent on every other layer. */
  ogee?: OgeeEdgeRecord;
  /** Modeled cove edge (v428coveedge): present only
   * on a COVE layer the opt-in classifier emitted —
   * measured span/terminations, profile width/height,
   * concave radius + arc centre, face and the recorded
   * config/crib cove bit (never invented, roundover/
   * ogee/core-box bits never substituted); a bottom
   * record carries edge="bottom" + face_z_mm and flies
   * only side-B. The layer loops are the cove band
   * outline (wall line to face contour); centres are
   * the span midpoint. Absent on every other layer. */
  cove?: CoveEdgeRecord;
  /** Modeled bead edge (v428beadedge): present only
   * on a BEAD layer the opt-in classifier emitted —
   * measured span/terminations, profile width/height,
   * bead radius + centre, quirk radius + centre, face
   * and the recorded config/crib bead bit (never
   * invented, roundover/cove/ogee/core-box bits never
   * substituted); a bottom record carries
   * edge="bottom" + face_z_mm and flies only side-B.
   * The layer loops are the bead band outline (wall
   * line to face contour); centres are the span
   * midpoint. Absent on every other layer. */
  bead?: BeadEdgeRecord;
  /** Modeled thumbnail edge (v428thumbnailedge):
   * present only on a THUMBNAIL layer the opt-in
   * classifier emitted — measured span/terminations,
   * profile width/height, crown ellipse semi-axes +
   * centre, fillet radius + centre, shoulder, face
   * and the recorded config/crib thumbnail bit (never
   * invented, roundover/bead/cove/ogee/core-box bits
   * never substituted); a bottom record carries
   * edge="bottom" + face_z_mm and flies only side-B.
   * The layer loops are the thumbnail band outline
   * (wall line to face contour); centres are the span
   * midpoint. Absent on every other layer. */
  thumbnail?: ThumbnailEdgeRecord;
  /** Modeled astragal edge (v428astragaledge):
   * present only on an ASTRAGAL layer the opt-in
   * classifier emitted — measured span/terminations,
   * profile width/height, half-round radius + centre,
   * both quirk radii + centres, ledge, face and the
   * recorded config/crib astragal bit (never
   * invented, bead/thumbnail/roundover/cove/ogee/
   * core-box bits never substituted); a bottom record
   * carries edge="bottom" + face_z_mm and flies only
   * side-B. The layer loops are the astragal band
   * outline (wall line to face contour); centres are
   * the span midpoint. Absent on every other layer. */
  astragal?: AstragalEdgeRecord;
  /** Modeled ovolo edge (v428ovoloedge):
   * present only on an OVOLO layer the opt-in
   * classifier emitted — measured span/terminations,
   * profile width/height, crown radius + centre,
   * both fillet radii + centres, ledge, face and the
   * recorded config/crib ovolo bit (never
   * invented, bead/thumbnail/roundover/cove/ogee/
   * core-box bits never substituted); a bottom record
   * carries edge="bottom" + face_z_mm and flies only
   * side-B. The layer loops are the ovolo band
   * outline (wall line to face contour); centres are
   * the span midpoint. Absent on every other layer. */
  ovolo?: OvoloEdgeRecord;
  /** Modeled scotia edge (v428scotiaedge):
   * present only on an SCOTIA layer the opt-in
   * classifier emitted — measured span/terminations,
   * profile width/height, scoop radius + centre,
   * both fillet radii + centres, ledge, face and the
   * recorded config/crib scotia bit (never
   * invented, bead/thumbnail/roundover/cove/ogee/
   * core-box bits never substituted); a bottom record
   * carries edge="bottom" + face_z_mm and flies only
   * side-B. The layer loops are the scotia band
   * outline (wall line to face contour); centres are
   * the span midpoint. Absent on every other layer. */
  scotia?: ScotiaEdgeRecord;
  /** Modeled cavetto edge (v428cavettoedge):
   * present only on a CAVETTO layer the opt-in
   * classifier emitted — measured span/terminations,
   * profile width/height, arc radius + centre,
   * bottom fillet radius + centre, ledge, top ledge,
   * top band, face and the recorded config/crib
   * cavetto bit (never invented, scotia/bead/
   * thumbnail/roundover/cove/ogee/core-box bits never
   * substituted); a bottom record carries
   * edge="bottom" + face_z_mm and flies only side-B.
   * The layer loops are the cavetto band outline
   * (wall line to face contour); centres are the span
   * midpoint. Absent on every other layer. */
  cavetto?: CavettoEdgeRecord;
  /** Modeled tongue-and-groove edge
   * (v428tonguegrooveedge): present only on a
   * TONGUE/GROOVE layer the opt-in classifier
   * proposed — the measured joint (span, width,
   * band thickness, centre offset, cheeks/lips,
   * mating clearance when paired) and the recorded
   * tonguegroove bit set (never invented). The layer
   * loops are the joint band outline. */
  tonguegroove?: TonguegrooveEdgeRecord;
  /** Modeled finger/box joint edge
   * (v428fingerjointedge): present only on a
   * FINGERPINS/FINGERSOCKETS layer the opt-in
   * classifier proposed — the measured joint (span,
   * width, band width, count, pitch, centre offset,
   * cheeks/lips, mating clearance when paired) and
   * the recorded fingerjoint bit set (never
   * invented). The layer loops are the joint band
   * outline. */
  fingerjoint?: FingerjointEdgeRecord;
  /** Modeled half-lap edge joint
   * (v428halflapedge): present only on a
   * HALFLAPLOWER/HALFLAPUPPER layer the opt-in
   * classifier proposed — the measured joint (span,
   * lap length/thickness/depth, shoulder, mating
   * clearance when paired) and the recorded halflap
   * bit set (never invented). The layer loops are
   * the lap band outline. */
  halflap?: HalflapEdgeRecord;
  /** Modeled rabbet edge joint
   * (v428rabbetedge): present only on a
   * RABBETTOP/RABBETBOTTOM layer the opt-in
   * classifier proposed — the measured joint (span,
   * rabbet width/thickness/depth, shoulder, mating
   * clearance when paired) and the recorded rabbet
   * bit set (never invented). The layer loops are
   * the rabbet band outline. */
  rabbet?: RabbetEdgeRecord;
  /** Modeled bridle (open mortise-tenon) edge
   * joint (v428bridleedge): present only on a
   * BRIDLETENON/BRIDLEMORTISE layer the opt-in
   * classifier proposed — the measured joint
   * (segment span/terminations, length/depth,
   * thickness/channel, cheeks/lips, corner radius,
   * mating clearance when paired) and the recorded
   * bridle bit set (never invented). The layer
   * loops are the segment band outline. */
  bridle?: BridleEdgeRecord;
  /** Modeled engraving groove (v428engraving): present
   * only on an ENGRAVING layer the opt-in classifier
   * emitted — measured profile/width/depth/face, the
   * recorded tool (config/crib, never invented) and
   * each stroke's centreline polyline. The layer
   * contour is the centreline set itself. Absent on
   * every other layer (default-off byte-identical). */
  engraving?: EngravingRecord;
  /** V-carve flat-clearing endmill (V4.25 F1): the diameter in mm
   * of the flat endmill that clears the flat region — the largest
   * standard endmill no wider than the V-bit, so the strip it
   * leaves is a V-bit strip-contour band away from the boundary. The
   * layer builder carries it (the fixture builder now; the
   * classifier's future F2 rule later). The generator looks the
   * tool up in the chosen plan by this diameter and clears the
   * flat's interior with it (its centre inset by its radius from
   * the flat boundary, on its own stepover); without it the V-bit
   * contour family clears the whole flat (F4 §4). The estimator
   * prices flat_feed_mm at this tool's feed. */
  flat_endmill_dia_mm?: number;
  /** V-carve flat clearing, summed over the layer's loops (V4.16
   * F7, fallback contours F4 §4): the geometry buildVCarve's flat
   * clearing actually covers — the endmill raster on the F1 path,
   * the contour family plus supplement on the fallback — as
   * measured by vcarveFlatStats (lib/geometry/offset.ts) from the
   * loops themselves — the layer builder carries them (the fixture
   * builder now; the classifier's future F2 rule later). The
   * estimator prices them in estVCarve; layers without them fall
   * back to the old area-based flat term. */
  flat_feed_mm?: number;
  flat_plunges?: number;
  flat_across_mm?: number;
  /** V-carve flat-boundary pass, summed over the layer's loops (V4.16
   * F10, lobes F1/F4 §4): the boundary lobes buildVCarve traces at
   * the flat depth, as measured by vcarveFlatStats
   * (lib/geometry/offset.ts) from the loops themselves — the layer
   * builder carries them (the fixture builder now; the classifier's
   * future F2 rule later). feed = Σ lobe perimeters; plunges = 1
   * per lobe. The estimator prices them in estVCarve; layers
   * without them price zero for the pass (the old behaviour). */
  flat_boundary_feed_mm?: number;
  flat_boundary_plunges?: number;
  /** V-carve flat STRIP contours, summed over the layer's loops
   * (V4.25 F1 band, F4 contours): the contour-parallel V-bit
   * passes buildVCarve emits over the band the flat endmill cannot
   * reach (clearance R..R+r_em) on the ridge step, as measured by
   * vcarveFlatStats (lib/geometry/offset.ts) with maxInsetMm — the
   * layer builder carries them (the fixture builder now; the
   * classifier's future F2 rule later). feed = Σ contour
   * perimeters + pass-link lengths (V4.26 pass-linking); plunges =
   * entries from clearance; across = Σ horizontal rapids of the
   * guard-rejected links. The
   * estimator prices them in estVCarve at the V-bit's rates;
   * layers without them price zero for the strip (the old
   * behaviour — the fallback family covered the whole flat). */
  flat_strip_feed_mm?: number;
  flat_strip_plunges?: number;
  flat_strip_across_mm?: number;
  /** V-carve centerline runs, summed over the layer's loops (V4.16
   * F6): the geometry buildVCarve's centerline passes actually cut,
   * as measured by vcarveCenterlineStats (lib/execution/toolpaths.ts)
   * from the loops themselves — the layer builder carries them (the
   * fixture builder now; the classifier's future F2 rule later).
   * feed = Σ run polyline lengths (incl. the end extensions);
   * runs = emitted narrow-run count; first/last depth = Σ depth
   * (clearance / tan(θ/2)) of each run's first/last point; across
   * = Σ dist(end of run k, start of run k+1) WITHIN each loop —
   * the rapid into a loop's first run is inter-entry travel (E3's
   * plan-level domain) and is excluded. The estimator prices them
   * in estVCarve; layers without them fall back to the perim term. */
  centerline_feed_mm?: number;
  centerline_runs?: number;
  centerline_first_depth_mm?: number;
  centerline_last_depth_mm?: number;
  centerline_across_mm?: number;
  /** V-carve inter-section entry rapids, summed over the layer's
   * sections in buildVCarve's emission order (V4.16 F12): the
   * horizontal rapid into each section after the first (centerline
   * -> boundary -> strip/raster within a loop, raster -> next
   * loop's centerline; one boundary section per offset lobe),
   * chained from the sections' first/last points (vcarveEntryMm,
   * lib/execution/toolpaths.ts). The entry's very first op is
   * excluded (E3's plan-level domain). The estimator prices it at
   * the rapid rate in estVCarve; layers without it price 0 (the
   * F6/F7 stats without the chain). */
  vcarve_entry_mm?: number;
}

/** One layer in a job: a named cut on one part at one Z band.
 * Layer names are P<part>__<KIND>[_D<depth>][_START<depth>], e.g.
 * P01_P01__POCKET_D1.50. floor_z / depth_total are carried by
 * pocket and facing layers (a facing layer's floor_z is the
 * part top; a drill layer has neither); centres / diameter are
 * drill-only; depends_on names the facing/parent pocket a
 * drill or child pocket cuts after (BRA-14). A finish layer
 * (V4.15, operation "finish") carries no DXF loops — its
 * geometry is the `surface` payload (the NURBS surface); it has
 * segment_count 0 and no floor_z (the floor IS the surface). */
export interface JobLayer {
  layer: string;
  part: string;
  operation: LayerOperation;
  floor_z?: number;
  start_depth: number;
  cut_depth: number;
  depth_total?: number;
  segment_count: number;
  centres?: [number, number][];
  diameter?: number;
  depends_on?: string;
  est: LayerEstimate;
  /** V4.15: the sculpted surface this layer finishes. Present
   * only on finish layers. */
  surface?: FinishSurface;
  /** Side-B synthetic layer (v428sidebtoolpaths, F2c):
   * "bottom" marks a layer synthesised at plan time from
   * the bottom census — it has no DXF entities; its
   * geometry is footprint_mm (pocket, side-A sheet frame)
   * or centres/diameter (drill, side-A sheet frame), and
   * the generator mirrors it into the flipped frame.
   * Absent on every classifier layer (byte-identical). */
  side?: "bottom";
  footprint_mm?: [number, number, number, number];
  /** Non-rectangular side-B pocket only (v428sidebnonrect):
   * the floor outline in the side-A sheet frame; the
   * generator mirrors it and clears it with buildPocket
   * (the top-side pocket machinery). Absent on rectangular
   * side-B pockets (footprint rectangle, byte-identical). */
  outline_mm?: BottomOutline;
}

/** One part's placement on the sheet (layout output). x_mm /
 * y_mm are the part's lower-left corner; the usable-area box
 * bounds the kerf curves, not the parts (V3, kerf-only edge
 * inset). */
export interface LayoutPlacement {
  name: string;
  w_mm: number;
  d_mm: number;
  x_mm: number;
  y_mm: number;
  rotate_z_deg: number;
  /** Null when the part has no profile layer (no kerf to
   * space by). */
  profile_tool_dia_mm: number | null;
  /** F1 slice (a): the sheet this part is assigned to
   * (0-based, into Job.sheets). x_mm/y_mm are coordinates on
   * THAT sheet. Present only on a multi-sheet job — a
   * single-sheet job's layout is byte-identical to before. */
  sheet?: number;
  /** Grain constraint (v428grainconstraint): the sheet axis
   * this part's grain runs along, present only on a
   * grain-constrained part (its pack rotation is 0, never
   * 90 cross-grain). Absent otherwise — unconstrained
   * layouts are byte-identical. */
  grain?: GrainDirection;
}

/** Grain-constraint yield record (v428grainconstraint):
 * what honoring per-part grain cost vs packing the same
 * rects unconstrained. Areas are required usable extents
 * (parts + kerf bounding box) summed over sheets.
 * unconstrained is null when the unconstrained pack itself
 * does not fit (the greedy rotation choice can dead-end
 * where the constrained pack fits) — named, never faked. */
export interface GrainConstraintRecord {
  axis: GrainDirection;
  parts: { name: string; grain: GrainDirection }[];
  constrained: { sheets: number; required_area_mm2: number };
  unconstrained: { sheets: number; required_area_mm2: number } | null;
  delta_area_mm2: number | null;
  delta_pct: number | null;
}

/** One sheet of a multi-sheet job (F1 slice a): the parts
 * assigned to it (their LayoutPlacement entries carry the
 * per-sheet coordinates) and the sheet's material — the given
 * --material, or the per-sheet suggestion when none was
 * given. F1 slice (b): guides clamp each sheet against its
 * own material/cuts (Workholding.sheets) and G-code posts
 * one file per sheet (GcodeStamp.sheet). */
export interface SheetLayout {
  index: number;
  parts: string[];
  material: MaterialSpec;
}

/** One layout's measured yield (v428trueshapenest):
 * sheet count, required usable extents (parts + kerf
 * insets; per-sheet max on a split), and true-shape yield
 * = summed outline-polygon area / summed required-extents
 * area, percent. */
export interface NestingYield {
  sheets: number;
  required_mm: [number, number];
  yield_pct: number;
}

/** Motion-aware nesting adjudication (v428nestmotion):
 * both candidate layouts priced counterfactually at layout
 * time (clone + forced shelf/nested layout + planJobLayers,
 * the same core plan() uses), so shelf/nested Plan A
 * seconds are the totals the flown job carries, not a
 * proxy. Combined criterion: fewer sheets dominates; same
 * sheets, nested iff area_ratio * plan_a_ratio < 1 (equal
 * log weighting — a % of motion costs a % of sheet area);
 * more sheets never wins on motion alone. */
export interface NestingMotion {
  shelf_plan_a_seconds: number;
  nested_plan_a_seconds: number;
  delta_seconds: number;
  delta_pct: number;
  area_delta_pct: number;
  combined_ratio: number;
  criterion: string;
  method: string;
}

/** The nesting adjudication record (see Job.nesting). */
export interface NestingRecord {
  chosen: "true_shape" | "shelf";
  rotations_deg: number[];
  shelf: NestingYield;
  nested: NestingYield | null;
  reason: string;
  /** Counterfactual Plan A pricing of both layouts
   * (v428nestmotion); null when motion could not be priced
   * (no layers / no plan / counterfactual failure), with
   * motion_unavailable naming why and adjudication falling
   * back to the area criterion — never an invented number.
   * Absent on records written before v428nestmotion. */
  motion?: NestingMotion | null;
  motion_unavailable?: string;
  /** Placed outline polygons by part name, usable-area
   * coordinates; only when chosen is "true_shape". Parts
   * whose outline was not recorded nest by bbox rect and
   * are named in bbox_fallback_parts. */
  polygons?: Record<string, [number, number][]>;
  bbox_fallback_parts?: string[];
  /** Present (true) only when the default adjudication
   * (v428nestdefault: no true_shape_nesting key anywhere)
   * chose the nested layout — an explicit opt-in record
   * carries no mark, and a default no-win carries no
   * record at all (byte-identical shelf). */
  defaulted?: true;
}

/** The spacing rules the layout enforced (layout.py). gap_mm is
 * the requested part gap; the enforced gap is
 * max(gap_mm, D_A + D_B + web_min_mm) — kerf + web + kerf
 * between parts, kerf only to the usable-area boundary. */
export interface Spacing {
  rule: string;
  gap_mm: number;
  web_min_mm: number;
  edge_inset: string;
  pin_clearance_mm: number;
  /** Null for scene layout (no pre-pass ran). */
  profile_tools_from: string | null;
  /** Null when the layout was not re-checked (no placements
   * or no plan). */
  check: string | null;
}

/** The suggested sheet: the smallest stock the layout fits on. */
export interface SuggestedMaterial {
  x: number;
  y: number;
  thickness: number;
}

/** One board of a thickness option (F3): the stock to buy and
 * the parts cut from it. */
export interface ThicknessOptionBoard {
  material: MaterialSpec;
  parts: string[];
}

/** One priced thickness option (F3): the boards, and the
 * pricing the operator compares — board count / setups, total
 * stock volume to buy, and the facing removal (bbox-area
 * estimate: footprint area x depth faced down; the facing
 * layer cuts the part outline, so this is an upper bound).
 * There is no material price in config, so the pricing is the
 * exact cost drivers, never an invented dollar figure. */
export interface ThicknessOption {
  id: "one_board_facing" | "per_thickness_boards";
  boards: ThicknessOptionBoard[];
  board_count: number;
  setups: number;
  stock_volume_mm3: number;
  facing_parts: string[];
  facing_removal_bbox_mm3: number;
}

/** The thickness options for a multi-thickness job (F3,
 * DroneAll): parts of two or more thicknesses were forced
 * into one stock choice — one suggested board at the tallest
 * thickness, thinner parts silently faced down. The plan now
 * presents BOTH priced options (one board + facing vs a
 * board per thickness) and records NO choice: `choice` stays
 * null until the operator picks — silently picking a default
 * would be Brandon's call. The as-laid-out layout /
 * suggested_material is the one-board option, labeled as
 * such, not a chosen default. */
export interface ThicknessOptions {
  part_thicknesses_mm: number[];
  options: ThicknessOption[];
  choice: "one_board_facing" | "per_thickness_boards" | null;
}

/** Tabs on one plan layer (toolplan tabs rule: <80 mm perimeter
 * → 2, <150 → 3, else 4; profile layers only, never drilled /
 * bored holes). Null when the layer takes no tabs. */
export interface PlanLayerTabs {
  count: number;
  length_mm: number;
  thickness_mm: number;
}

/** Cut direction for one plan layer (V4.21c / the F11 hook): "climb"
 * is the generator's hard-coded convention (outer profiles CW,
 * pockets / through-cuts CCW); "conventional" cuts every loop of
 * the layer the other way round. Absent = climb. The planner never
 * sets it today (no config surface); the generator reads it as the
 * layer default that the per-loop grain rule overrides. */
export type CutDirection = "climb" | "conventional";

/** Rest corner-run entry/exit extension (v428restcorneronly,
 * REc): a corner-only rest run extends this far along the
 * wall contour past the uncovered corner zone at both ends,
 * so the plunge/retract column sits in stock the rough
 * tool's disc sweep already cleared. Shared by the planner
 * estimator and the generator so priced and flown run
 * lengths agree. */
export const REST_CORNER_ENTRY_EXT_MM = 1.0;

/** Rest-machining record on a rest finish layer
 * (v428restcorners, REa): the corner residual the planner
 * derived from the layer record (corner radius, depth,
 * rough radius — the analytic form of the sim stock_extra
 * corner wedge, 4 corners x (R-c)^2(1-pi/4) x depth),
 * before and after the rest pass, against the named
 * threshold that emitted it. Present only on a rest pass
 * (toolplan.rest_machining on); absent keeps plans
 * byte-identical. The generator flies the pass corner-only
 * (v428restcorneronly, REc): only wall-contour runs the
 * rough tool's disc sweep did not cover, derived from
 * corner_radius_before_mm; a bogus record (rough radius at
 * or below the rest tool radius, non-finite) falls back to
 * the whole wall contour, named in the entry note. */
export interface PlanLayerRest {
  residual_before_mm3: number;
  residual_after_mm3: number;
  threshold_mm3: number;
  corner_radius_before_mm: number;
  corner_radius_after_mm: number;
}

/** Cavity bulk+rest record (v428em1cavityrest): present
 * only on the rest entry of a split island cavity (side-B
 * synthesis) — a bulk tool sized to the inscribed width
 * clears the interior first (kind "rough", same layer,
 * ordered before), this entry's clearance-sized tool
 * flies only the residual runs the bulk disc sweep did
 * not cover. The generator derives the bulk centre path
 * from bulk_dia_mm/bulk_stepover_mm and keeps rest runs
 * by exact disc coverage; a bogus record (bulk dia at or
 * below the rest tool, non-finite) falls back to the
 * whole-pocket clearing, named in the entry note — the
 * safe form, never a silent partial cut. residual_area_mm2
 * is the planner's grid erosion/dilation estimate that
 * priced the split; clearance_mm/inscribed_mm are the
 * census measurements that forced the small tool. */
export interface PlanLayerCavityRest {
  bulk_tool_id: string;
  bulk_dia_mm: number;
  bulk_stepover_mm: number;
  residual_area_mm2: number;
  clearance_mm: number;
  inscribed_mm: number;
}

/** A rest region the planner derived but did not fly
 * (v428restcorners): named on the plan, never silent,
 * never gouged. Present with rest_machining on and an
 * unfittable region, or — v428restdefault REb default
 * adjudication — with the rest_machining key absent and
 * a final-tool corner residual over threshold (reason
 * rest_not_enabled: flying by default measured
 * +3.1..+98% total where it fires, so the default
 * measures + names the leftover instead; explicit false
 * stays silent byte-identical). residual_mm3 is null
 * when the residual itself could not be derived
 * (unknown corner radius). */
export interface PlanRestNotFlown {
  layer: string;
  reason:
    | "rest_not_enabled"
    | "no_smaller_tool"
    | "corner_radius_unknown"
    | "overcut_pocket"
    | "floor_fillet_no_bullnose"
    | "island_clip"
    | "depth_unknown";
  residual_mm3: number | null;
  detail: string;
}

/** One layer's assignment inside a plan. kind is the tool
 * the layer runs with: "endmill" for profile / pocket cuts,
 * "drill" for drilled holes, "bore" for holes bored with an
 * endmill, "rough" / "finish" for the two passes of a finish
 * variant (the finish layer re-runs the profile with the
 * smallest smaller endmill and a wall allowance), "v-bit" for
 * a V-carve engraving pass (V4.16), "ball-nose" for a
 * roundover contour-pass layer (v428roundoverfly). */
export interface PlanLayer {
  layer: string;
  operation: LayerOperation;
  kind: "endmill" | "drill" | "bore" | "rough" | "finish" | "v-bit" | "spot-drill" | "reamer" | "tap" | "ball-nose" | "radius-bit" | "thread-mill" | "t-slot" | "dovetail" | "core-box" | "ogee" | "cove" | "bead" | "thumbnail" | "astragal" | "ovolo" | "scotia" | "cavetto" | "tonguegroove" | "fingerjoint" | "halflap" | "rabbet" | "bridle";
  tool_id: string;
  seconds: number;
  allowance_mm: number;
  /** Rough-only per-loop wall allowance (v426loopisland
   * roughallow): one entry per pocket outer loop (the
   * generator's skipped-record loop numbering), overriding
   * allowance_mm loop by loop — rough to design (0) on a
   * loop whose finish is clipped by an island, allowance
   * only where the finish flies. Absent = allowance_mm on
   * every loop. A bogus record (wrong length, non-finite or
   * negative entry) reads as absent in the generator, never
   * a partial bogus read. The planner emits it only with
   * partial island-finish admission; stored/hand records
   * may carry it today. */
  allowance_by_loop_mm?: number[];
  /** Deliberate wall overcut in mm/side (B24): 0 when the
   * tool fits the pocket/slot, > 0 when it overcuts the
   * walls to avoid adding a tool. */
  overcut_mm_per_side: number;
  /** Rough-only (V4.17): the height above the layer floor the
   * rough stops at, leaving stock for the finish. Set by the
   * planner when the finish is a bull-nose — the fillet zone
   * (rc high) belongs to the finish: a flat rough descending
   * to the floor would cut the fillet away by the wall
   * allowance, and the finish cannot put material back.
   * 0 / absent = cut to the floor. */
  floor_stock_mm?: number;
  /** Per-boundary floor stock (v428islandbasefillet):
   * the fillet tangent height at the pocket outer wall
   * / at island walls when they differ (ball route:
   * pocket-floor ring only, island-base ring only, or
   * differing radii). floor_stock_mm carries the max
   * (the rough stop); absent = both boundaries carry
   * floor_stock_mm (bull-nose / pre-slice plans,
   * byte-identical). 0 = that boundary is sharp and
   * finishes to the floor. */
  floor_stock_outer_mm?: number;
  floor_stock_island_mm?: number;
  /** Span-aware floor stock (v428partialfloorisland):
   * partial pocket-floor / island-base roundover spans
   * flown on this pocket — the wedge stock stands only
   * along each measured span; the sharp remainder
   * finishes to the floor. Carried on rough + finish
   * (+ third/rest) entries of the ball route. Absent =
   * full-ring / bull-nose stock, byte-identical. */
  floor_stock_partial?: { radius_mm: number; partial: PartialRoundoverSpan }[];
  /** Cut direction for this layer (F11 hook, V4.21c): the layer
   * default the per-loop grain rule overrides — a loop whose
   * critical edges run with the grain cuts conventional, every
   * other loop cuts this. Absent = "climb". */
  cut_direction?: CutDirection;
  /** Pocket clearing strategy (v428adaptiveclear): "adaptive"
   * flies the constant-engagement morph spiral on eligible
   * loops (conventional fallback by name otherwise). Absent
   * = conventional offset rings, byte-identical. Planner
   * stamps it from toolplan.adaptive_clearing (default ON
   * since v428adaptivedefault; explicit false opts out),
   * on pocket rough/endmill layers, never finish. */
  clearing?: "adaptive";
  /** Radial engagement bound (mm) for adaptive clearing;
   * absent = tool stepover. */
  adaptive_engagement_mm?: number;
  /** Chip-thinning feed-up cap multiplier
   * (v428chipthinning); absent = x2 default, 1 = off.
   * Stamped only when configured. */
  adaptive_feed_up_max?: number;
  /** Machine max feed (mm/s) clamping the chip-thinning
   * feed-up; stamped only when machine_limits is
   * configured. Absent = no machine clamp (the post's own
   * max-feed refusal still applies at posting). */
  adaptive_max_feed_mm_s?: number;
  /** Rest-machining record (v428restcorners): present only
   * on a rest finish pass emitted under
   * toolplan.rest_machining; absent = no rest pass,
   * byte-identical to before. */
  rest?: PlanLayerRest;
  /** Dogbone/T-bone relief record (v428dogbonerelief):
   * present only on the final entry of a pocket/profile
   * layer carrying an opt-in census — flown corners
   * (style, disc centre, overcut) sized from this
   * entry's tool, plus corners refused by name with
   * binding reason + remedy. Absent = no relief,
   * byte-identical. The generator plunges the discs
   * after the host layer; sim declares exactly them. */
  dogbone_relief?: DogboneReliefRecord;
  /** Cavity bulk+rest record (v428em1cavityrest): present
   * only on the rest entry of a split island cavity;
   * absent = single-tool pocket, byte-identical. */
  cavity_rest?: PlanLayerCavityRest;
  tabs: PlanLayerTabs | null;
  note: string;
  /** Setup this layer flies in (v428sidebtoolpaths, F2c):
   * present only on a two-sided job with a side-B program —
   * registration + top work "A", bottom features + the
   * deferred outer profile "B" (profile-last across both
   * setups, tabs riding the side-B profile). Absent on a
   * one-sided plan, byte-identical to before. */
  side?: "A" | "B";
}

/** One tool in a plan's complement. `peck` is drill-only
 * (true when the drill pecks — the peck depth is the drill's
 * own diameter, see the estimator). `angle_deg` is V-bit-only
 * (V4.16): the included angle, carried so the generator's
 * JobTool has it — the planner never guesses it. kind
 * "ball-nose" is V4.15: the finishing tool for sculpted
 * surfaces; its stepover_mm is the raster stepover (from the
 * scallop target), not a pocket stepover. `corner_radius_mm`
 * is bull-nose-only (V4.17): the corner radius the planner
 * recorded for the finish tool. */
export interface PlanTool {
  id: string;
  kind: "endmill" | "drill" | "v-bit" | "spot-drill" | "reamer" | "tap" | "ball-nose" | "bull-nose" | "radius-bit" | "thread-mill" | "t-slot" | "dovetail" | "core-box" | "ogee" | "cove" | "bead" | "thumbnail" | "astragal" | "ovolo" | "scotia" | "cavetto" | "tonguegroove" | "fingerjoint" | "halflap" | "rabbet" | "bridle";
  dia_mm: number;
  /** Flute direction (V4.21d), endmills only: "compression" is the
   * through-cut bit (up-cut at the tip, down-cut above — clean faces
   * top and bottom). Absent = unspecified (a plain endmill). The
   * profile stays the kind's profile — a compression endmill is flat. */
  flute?: FluteDirection | null;
  angle_deg?: number | null;
  corner_radius_mm?: number | null;
  /** Radius-bit form radius (v428radiusbitroute). */
  radius_mm?: number | null;
  /** Thread-mill tooth pitch (v428threadmilling). */
  pitch_mm?: number | null;
  /** Thread-mill reach (v428threadmilling). */
  reach_mm?: number | null;
  /** Keyhole/T-slot neck diameter (v428keyholeslot). */
  neck_dia_mm?: number | null;
  /** Keyhole/T-slot head (cutter) diameter. */
  head_dia_mm?: number | null;
  /** Keyhole/T-slot head (cutter) height. */
  head_height_mm?: number | null;
  /** Keyhole/T-slot head bottom above the tip (0 for
   * a keyhole bit, cutter at the tip). */
  head_bottom_mm?: number | null;
  /** Ogee bit form profile (v428ogeeedge): profile
   * width/height + concave/convex radii the recorded
   * bit cuts; dia_mm is its maximum diameter. */
  profile_width_mm?: number | null;
  profile_height_mm?: number | null;
  concave_radius_mm?: number | null;
  convex_radius_mm?: number | null;
  inflection_offset_mm?: number | null;
  inflection_height_mm?: number | null;
  concave_centre_mm?: [number, number] | null;
  convex_centre_mm?: [number, number] | null;
  /** Cove bit arc centre (v428coveedge): profile-
   * coordinate centre of the measured concave curve;
   * profile_width/height + radius_mm carry the form. */
  centre_mm?: [number, number] | null;
  /** Bead bit form radii + arc centres (v428beadedge):
   * profile-coordinate centres of the measured bead
   * and quirk curves; profile_width/height +
   * bead/quirk radius carry the form. */
  bead_radius_mm?: number | null;
  quirk_radius_mm?: number | null;
  bead_centre_mm?: [number, number] | null;
  quirk_centre_mm?: [number, number] | null;
  /** Thumbnail bit form profile (v428thumbnailedge):
   * crown ellipse semi-axes + centre and shoulder
   * fillet radius + centre of the measured edge;
   * profile_width/height carry the form. */
  crown_a_mm?: number | null;
  crown_b_mm?: number | null;
  crown_centre_mm?: [number, number] | null;
  fillet_radius_mm?: number | null;
  fillet_centre_mm?: [number, number] | null;
  /** Astragal bit form profile (v428astragaledge):
   * half-round radius + centre (bead_radius_mm /
   * bead_centre_mm above) and both quirk radii +
   * centres of the measured edge; profile_width/
   * height carry the form. */
  top_quirk_radius_mm?: number | null;
  top_quirk_centre_mm?: [number, number] | null;
  bottom_quirk_radius_mm?: number | null;
  bottom_quirk_centre_mm?: [number, number] | null;
  /** Ovolo bit form profile (v428ovoloedge):
   * crown radius + centre (crown_centre_mm above)
   * and both fillet radii + centres of the measured
   * edge; profile_width/height carry the form. */
  crown_radius_mm?: number | null;
  top_fillet_radius_mm?: number | null;
  top_fillet_centre_mm?: [number, number] | null;
  bottom_fillet_radius_mm?: number | null;
  bottom_fillet_centre_mm?: [number, number] | null;
  /** Scotia bit form profile (v428scotiaedge):
   * scoop radius + centre (scoop_centre_mm above)
   * and both fillet radii + centres of the measured
   * edge; profile_width/height carry the form. */
  scoop_radius_mm?: number | null;
  scoop_centre_mm?: [number, number] | null;
  /** Cavetto bit form profile (v428cavettoedge):
   * arc radius + centre, bottom fillet radius +
   * centre (above), ledge/top-ledge/top-band of the
   * measured edge; profile_width/height carry the
   * form. */
  arc_radius_mm?: number | null;
  arc_centre_mm?: [number, number] | null;
  ledge_mm?: number | null;
  top_ledge_mm?: number | null;
  top_band_mm?: number | null;
  /** Tonguegroove bit-set form (v428tonguegrooveedge):
   * joint kind + tongue thickness / groove width /
   * protrusion / depth / centre offset / cheeks of
   * the measured edge; profile_width/height carry
   * the form. */
  joint?: "tongue" | "groove" | "pins" | "sockets" | "lower" | "upper" | "top" | "bottom" | "tenon" | "mortise" | null;
  tongue_thickness_mm?: number | null;
  groove_width_mm?: number | null;
  tongue_protrusion_mm?: number | null;
  groove_depth_mm?: number | null;
  centre_offset_mm?: number | null;
  face_cheek_mm?: number | null;
  tip_cheek_mm?: number | null;
  /** Fingerjoint bit-set form (v428fingerjointedge):
   * pin thickness / socket width / protrusion /
   * depth / count / pitch of the measured edge;
   * joint + centre_offset + cheeks above carry the
   * rest, profile_width/height the form. */
  pin_thickness_mm?: number | null;
  socket_width_mm?: number | null;
  pin_protrusion_mm?: number | null;
  socket_depth_mm?: number | null;
  pin_count?: number | null;
  /** Halflap bit-set form (v428halflapedge):
   * lower/upper lap thickness + length of the
   * measured edge; joint + profile_width/height
   * carry the rest. */
  lower_thickness_mm?: number | null;
  upper_thickness_mm?: number | null;
  lower_length_mm?: number | null;
  upper_length_mm?: number | null;
  /** Rabbet bit-set form (v428rabbetedge):
   * top/bottom remaining thickness + length of the
   * measured edge; joint + profile_width/height
   * carry the rest. */
  top_remaining_mm?: number | null;
  bottom_remaining_mm?: number | null;
  top_width_mm?: number | null;
  bottom_width_mm?: number | null;
  /** Bridle bit-set form (v428bridleedge):
   * tenon/mortise thickness/width, length/depth,
   * segment widths of the measured (corner radius rides corner_radius_mm above)
   * edge; joint + centre_offset + cheeks above
   * carry the rest, profile_width/height the form. */
  tenon_thickness_mm?: number | null;
  mortise_width_mm?: number | null;
  tenon_length_mm?: number | null;
  mortise_depth_mm?: number | null;
  tenon_segment_mm?: number | null;
  mortise_segment_mm?: number | null;
  name: string;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  stepdown_mm: number;
  stepover_mm: number;
  tool_number: number;
  peck?: boolean;
  /** Provenance (v428toolcrib): present only for fields a
   * non-planner-default source supplied — crib entry, global
   * config, or per-tool config override. Absent = every
   * value is the planner default (byte-identical pre-crib
   * plans). Surfaced in the setup packet. */
  defaults_source?: Partial<
    Record<"feed_mm_s" | "plunge_mm_s" | "spindle_rpm" | "stepdown_mm" | "stepover_mm", ToolDefaultsSource>
  >;
  /** Feeds/speeds derivation (v428feedsspeeds): present only
   * when the material-class chipload derivation supplied the
   * feed and/or spindle — material class, effective chipload,
   * provenance (labelled unproven default vs recorded), and
   * every named machine-limit clamp. Absent = nothing derived
   * (override/crib/config/planner formula supplied the rates).
   * Surfaced in the setup packet. */
  feeds_derivation?: FeedsDerivation;
  /** Holder/shank dims (v428holdercollision): dia + exposed
   * length (tip to holder face) with per-field sources —
   * crib / config / config-override / labelled
   * default-unproven. Stamped on every newly planned tool;
   * absent on pre-slice stored plans, whose sim verify
   * carries no holder section (byte-identical). */
  holder?: ToolHolder;
}

/** One deliberate overcut (B24): a pocket/slot cut with a
 * tool wider than its narrowest spot, so the walls are cut
 * into by overcut_mm_per_side per side — never silent. */
export interface PlanOvercut {
  layer: string;
  tool_id: string;
  overcut_mm_per_side: number;
  min_width_mm: number;
}

/** One layer the planner skipped (V4.25 corpus-b3 — the B3 port):
 * a pocket no standard endmill admits — too narrow to fit, and
 * overcutting it would exceed the B24 limit. The plan covers the
 * cuttable layers; the skipped layer stays uncut by design, and
 * the record names the mechanism (never silently dropped). The
 * tool-size cap is deliberately NOT an admission test: a pocket
 * the cap alone blocks still refuses the job (V3's rule — the cap
 * is a layout constraint, not a geometry verdict). `detail` is the
 * full sentence (V3's reason text); `reason` is the stable code. */
export interface PlannerSkip {
  layer: string;
  operation: "pocket";
  reason: "no_tool_fits";
  detail: string;
  min_width_mm: number;
  required_overcut_mm_per_side: number;
  overcut_limit_mm_per_side: number;
  closest_tool_id: string;
}

/** One candidate plan. total_seconds is DERIVED (cutting +
 * change), never stored — see planTotalSeconds. variant is
 * "single" (one pass per layer) or "finish" (rough + finish
 * pass on the profile layers); tool_changes counts the
 * changes in the ordered layer list. tool_change_seconds is
 * the effective change cost the plan was ranked under (B24);
 * overcuts lists every deliberate overcut in the plan. */
export interface Plan {
  id: string;
  variant: "single" | "finish";
  change_seconds: number;
  cutting_seconds: number;
  dependency_warnings: string[];
  finish_pockets: number;
  layers: PlanLayer[];
  tool_changes: number;
  tools: PlanTool[];
  tool_change_seconds: number;
  overcuts: PlanOvercut[];
  /** B3 (V4.25 corpus-b3): the layers this plan skips — pockets
   * no standard endmill admits, left uncut by design. Optional
   * so plan literals built before the port still compile; always
   * set by planTools (possibly empty). Every plan from one
   * planTools call carries the same list — the skip is a property
   * of the layers, not the candidate. */
  skipped?: PlannerSkip[];
  /** E3 inter-entry travel (V4.24 slice 7): the centroid-proxy
   * travel of the plan's cut order (travel_mm), priced net of
   * the nominal first approaches (travel_priced_seconds), and
   * the netted nominal approaches (first_entry_approach_seconds).
   * Absent on plans built before the E3 port. cutting_seconds
   * INCLUDES travel_priced_seconds (V3 _build_candidate adds it
   * to cutting), so the total needs no extra term. */
  /** Rest regions derived but NOT FLOWN (v428restcorners;
   * v428restdefault default rest_not_enabled naming),
   * named with reason + residual. Present only with a
   * non-empty list; explicit rest_machining:false plans
   * never carry it (byte-identical conventional). */
  rest_not_flown?: PlanRestNotFlown[];
  travel_mm?: number;
  travel_priced_seconds?: number;
  first_entry_approach_seconds?: number;
}

/** A plan's total time in seconds: cutting + tool changes. */
export function planTotalSeconds(plan: Plan): number {
  return plan.cutting_seconds + plan.change_seconds;
}

/** The planner's output: ranked plans, the chosen one, and the
 * error when planning failed (then plans is empty). */
export interface ToolPlan {
  chosen: string;
  error: string | null;
  plans: Plan[];
}

/** One toolpath move (ts/toolpaths.ts Move). Arc moves carry the
 * centre offset (i, j) from the move start and the direction;
 * rapids and feeds are straight lines to (x, y, z). */
export type Move =
  | { t: "rapid"; x: number; y: number; z: number }
  | { t: "feed"; x: number; y: number; z: number }
  | { t: "arc"; x: number; y: number; z: number; i: number; j: number; cw: boolean };

/** One toolpath operation: one layer cut with one tool. */
export interface ToolpathOperation {
  operation: string;
  layer: string;
  /** Setup (v428sidebtoolpaths): present only on a
   * two-sided job's operations — G-code posts one file per
   * setup. Absent one-sided. */
  side?: "A" | "B";
  tool_id: string;
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
  moves: Move[];
}

/** Move counts for a toolpath set. */
export interface ToolpathStats {
  moves: number;
  operations: number;
  rapid: number;
  feed: number;
  arc: number;
}

/** A loop the tool cannot fit (no offset ring at tool radius):
 * no moves for that loop, recorded here with reason
 * "tool_too_large". A recorded skip, never a silent omission
 * and never a job failure. The runtime entry also carries the
 * loop index and a detail naming the mechanism — the filled-loop
 * case rides under "tool_too_large" and only its detail tells it
 * from "no ring fits" (V4.24 slice 12g); validate_job.ts requires
 * {loop, reason, detail} on every entry. */
export interface ToolpathSkipped {
  layer: string;
  loop: number;
  reason: string;
  detail: string;
}

/** The generated toolpaths (ts/toolpaths.ts, V3.1). Null until
 * the toolpaths stage runs. motion_time_s is the mechanistic
 * motion time from the generated moves (V3.14); the plan
 * estimate is the planner's pre-generation number, and the two
 * are quoted side by side, never conflated. */
export interface ToolpathSet {
  version: 1;
  plan: string;
  generator: string;
  clearance_z_mm: number;
  motion_time_s: number;
  motion_by_tool: Record<string, number>;
  motion_by_operation: Record<string, number>;
  operations: ToolpathOperation[];
  skipped: ToolpathSkipped[];
  stats: ToolpathStats;
  cut_order: string[];
  /** The Z model the moves are written in (job frame: Z=0 at the
   * bottom of stock). */
  z_model: string;
}

/** The contact-balance verdict for one placed clamp (V3.16).
 * "proven" = the balance holds with ratings recorded;
 * "unproven" = a needed rating is unknown (unmeasured, not
 * small); "insufficient" = a known rating falls short. */
export type BalanceVerdict = "proven" | "unproven" | "insufficient";

/** What one placed clamp must resist, and whether it can.
 * required_* are null when the requirement is undefined, not
 * zero — a single contact can never balance a moment, so with
 * no other pivot there is no couple to resist about
 * (mldxf_guides.py _moment_balance). */
export interface WorkholdingForceCheck {
  status: BalanceVerdict;
  hold_force_n: number | null;
  lateral_capacity_n: number | null;
  required_hold_down_n: number | null;
  required_lateral_n: number | null;
  worst_force_n: number | null;
  note: string;
}

/** One clamp as placed by guides (mldxf_guides.py). The
 * footprint is [width, depth] in mm on the sheet. x_mm / y_mm
 * are the clamp centre; slot names the slot it sits on
 * ("x-axis slot at y=… mm" / "y-axis slot at x=… mm");
 * slot_axis / slot_at_mm / slot_from_mm / slot_to_mm locate
 * that slot; roles name what the clamp provides at that spot
 * (hold-down / friction / edge-push / pin, and support). */
export interface PlacedClamp {
  /** F1 slice (b): the sheet this clamp sits on (0-based,
   * into Job.sheets). Present only on a multi-sheet job's
   * aggregate clamp list — x_mm/y_mm are coordinates on
   * THAT sheet. */
  sheet?: number;
  clamp_id: string;
  method: string;
  contact_type: ClampContactType;
  footprint_mm: FootprintMm;
  x_mm: number;
  y_mm: number;
  slot: string;
  slot_axis: "x" | "y";
  slot_at_mm: number;
  slot_from_mm: number;
  slot_to_mm: number;
  roles: string[];
  force_check: WorkholdingForceCheck;
  reason: string;
}

/** The moment balance about one placed clamp used as a pivot. */
export interface PivotBalance {
  pivot_x_mm: number;
  pivot_y_mm: number;
  tip_moment_n_mm: number;
  tip_known_capacity_n_mm: number;
  tip_unknown: boolean;
  yaw_moment_n_mm: number;
  yaw_known_capacity_n_mm: number;
  yaw_unknown: boolean;
}

/** The worst cut in the job (the one the balance is proved
 * against). */
export interface WorstCut {
  force_n: number;
  layer: string;
  sense: 1 | -1;
  tangent: [number, number];
  x_mm: number;
  y_mm: number;
}

/** Which sheet edges have a T-track slot alongside them. Four
 * sides is the goal; the fixture has no left slot, so the
 * balance says so (sides_without_slot) instead of pretending. */
export interface SlotsAlongEdges {
  top: boolean;
  bottom: boolean;
  left: boolean;
  right: boolean;
}

/** The contact-balance proof for the whole placement (V3.16):
 * for every sampled cut, placed contacts must balance lateral
 * force, yaw moment about every contact as pivot, and lift
 * moment, each with safety factor 2.0. worst_cut / z_top_mm /
 * required_hold_down_max_n are null when the balance has no
 * force to check (no samples) or no couple to resist about
 * (a single contact) — undefined, not zero. per_clamp is
 * keyed by clamp index as a string ("0", "1", …), the way the
 * Python dict's int keys serialise. */
export interface WorkholdingBalance {
  verdict: BalanceVerdict;
  friction_mu_default: number;
  safety_factor: number;
  required_hold_down_max_n: number | null;
  per_clamp: Record<string, { hold_down_rated_n: number | null; required_hold_down_n: number | null; required_lateral_n: number | null }>;
  per_pivot: PivotBalance[];
  reasons: string[];
  worst_cut: WorstCut | null;
  moment_note: string;
  note: string;
  sides_without_slot: string[];
  slots_along_edges: SlotsAlongEdges;
  z_top_mm: number | null;
}

/** One endmill layer's estimated tangential cutting force
 * (mldxf_guides.py _estimate_forces, first-order only). */
export interface ForceLayerEstimate {
  layer: string;
  operation: string;
  tool_id: string;
  force_n: number;
}

/** An alternative workholding method for areas the slots
 * cannot reach (same keep-out rules, placed by hand —
 * positions are never computed for off-slot methods). */
export interface WorkholdingAlternative {
  clamp_id: string;
  method: string;
  note: string;
}

/** The workholding section (guides output). Null balance fields
 * mean "not yet run". An unproven placement warns with the
 * numbers; an insufficient placement with >= 2 clamps (or a
 * single clamp on a wide sheet) refuses by name in guides
 * and never reaches this section. sheet_mm is the
 * sheet the clamps sit on; sheet_origin_on_bed_mm records the
 * placement assumption (the sheet's lower-left corner at the
 * bed origin) — if the operator places the sheet elsewhere,
 * the slot coordinates shift by the same offset. */
/** One sheet's workholding on a multi-sheet job (F1 slice
 * b): the full single-sheet guides result computed against
 * that sheet's material and that sheet's cuts only. */
export interface SheetWorkholding {
  index: number;
  parts: string[];
  workholding: Workholding;
}

export interface Workholding {
  /** F1 slice (b): per-sheet guides on a multi-sheet job.
   * Present only when Job.sheets has >1 sheet; the top-level
   * fields then aggregate (clamps tagged with their sheet,
   * balance/force_model from the worst sheet, sheet_mm the
   * largest sheet) and must not be read as one sheet's
   * clamping — sheets[] is the cut program. Absent on a
   * single-sheet job (byte-identical to before). */
  sheets?: SheetWorkholding[];
  clamps: PlacedClamp[];
  balance: WorkholdingBalance;
  force_model: {
    formula: string;
    note: string;
    per_layer: ForceLayerEstimate[];
    specific_cutting_energy_n_per_mm2: number;
    worst_force_n: number | null;
    worst_layer: string | null;
  };
  sheet_mm: [number, number];
  sheet_origin_on_bed_mm: [number, number];
  origin_keep_out_mm: number;
  alternatives: WorkholdingAlternative[];
  notes: string[];
  provenance: {
    clamps: ClampEntry[];
    clamps_version: number;
    guides_cli_version: string;
    machine: Machine;
    machine_id: string;
    machine_version: number;
  };
  recommendation: string;
}

/** One posted G-code file and its verification stamp (V3.8).
 * verified:false means the file no longer replays the
 * toolpaths — the CLI refuses it (gcode_unverified). */
/** One posted stock-zero probe program (v428stockprobe):
 * the separate G38.2 cycle beside a sheet's cutting .nc.
 * verified = the program parsed through the probe verifier
 * and its touch/compensation/offset math cross-checked
 * against the job stock + z_zero frame at post time — NOT a
 * live-machine claim (the program header labels the Masso
 * offset-update semantics unproven until dry-run). */
export interface StockProbeProgramRecord {
  /** Sheet index on a multi-sheet job; absent single-sheet. */
  sheet?: number;
  file: string;
  generated_at: string;
  post_id: string;
  sha256: string;
  verified: boolean;
}

/** One posted flip re-register probe program (v428flipprobe):
 * the side-B G38.2 cycle verifying the flipped sheet against
 * the flip-registration datum. verified = parsed + expected-
 * reading/gating math cross-checked at post time, NOT a
 * live-machine claim. */
export interface FlipProbeProgramRecord {
  sheet?: number;
  side: "B";
  file: string;
  generated_at: string;
  post_id: string;
  sha256: string;
  verified: boolean;
}

export interface GcodeStamp {
  /** F1 slice (b): the sheet this file cuts (0-based, into
   * Job.sheets). Present only on a multi-sheet job — one
   * entry per post PER SHEET. Absent on a single-sheet job. */
  sheet?: number;
  /** Setup (v428sidebtoolpaths): present only on a
   * two-sided job — one entry per post per setup (per
   * sheet). Absent one-sided. */
  side?: "A" | "B";
  file: string;
  generated_at: string;
  post_id: string;
  sha256: string;
  verified: boolean;
}

/** The stock the sim runs against (ts/sim.ts stockSpecFromJob).
 * x_min/y_min anchor the sheet; the stock top is the max part
 * z_top, not the suggested thickness. */
export interface SimStock {
  x_min: number;
  y_min: number;
  x_mm: number;
  y_mm: number;
  top_mm: number;
  suggested_thickness_mm: number;
}

/** One seek checkpoint: the stock state at a move. */
export interface SimCheckpoint {
  chunk: number;
  move: number;
  time_s: number;
}

/** The sim's checkpoint index (delta log + sparse checkpoints,
 * V3.5). */
export interface SimCheckpoints {
  bytes: number;
  checkpoint_cut_seconds: number;
  checkpoints: SimCheckpoint[];
  chunk_cut_seconds: number;
  chunks: number;
  file: string;
  format: number;
  moves: number;
}

/** The sim section (V3.4/V3.5). pitch_coarse means the pitch is
 * coarser than smallest-tool-diameter/10 — the job says so
 * (coarse_reason) instead of passing a coarse sim off as fine.
 * The compute backend used is recorded here by V4.11; until
 * then the field is absent. */
/** One part's stock-validation verdict (F10, design
 * `files/V3_SIM_VALIDATOR_DESIGN.md`). The validator (check B)
 * proves the finished stock IS the part, against the part solid
 * — independent of the toolpaths that check A (`sim`) already
 * verified. Verdict ladder: pass / expected_extra / fail. FAIL
 * never posts. */
export interface ValidationPartResult {
  part: string;
  verdict: "pass" | "expected_extra" | "fail";
  /** Named failure code, or null. Codes: stock_not_released
   * (the skin — extra stock joins the part to the sheet),
   * stock_oopsie (missing material inside the solid),
   * stock_extra (extra stock in the solid's voids or the kerf),
   * stock_extra_above (irregular extra stock above the part
   * top), stock_tab_destroyed (a tab cut through). */
  error: string | null;
  /** Missing material inside the solid (mm³) + the deepest
   * single uncovered run (mm) + the worst cluster's centroid
   * (job-frame mm), for debugging. */
  oopsie_volume_mm3: number;
  oopsie_max_depth_mm: number;
  oopsie_worst_cluster: [number, number] | null;
  /** Footprint-local extra stock (mm³) + its max thickness
   * (mm) — the sheet beyond the kerf is scrap, not counted. */
  extra_volume_mm3: number;
  /** The kerf/voids portion of extra_volume_mm3 (mm³): extra
   * stock below the part top, excluding the above-top wedge
   * and skipped-loop voids. This is the decomposition the
   * stock-triage slice pins: the pocket-corner wedge (a round
   * tool cannot clear a sharp internal corner) lives here,
   * while the facing corner wedge lives in the above-top
   * portion (extra_volume_mm3 minus this field). */
  extra_kerf_void_mm3: number;
  extra_max_thickness_mm: number;
  /** The worst extra cluster's centroid (job-frame mm), for
   * debugging — the extra verdict names no location without it. */
  extra_worst_cluster: [number, number] | null;
  /** Where connected extra stock joins the part (mm²) — the
   * release path's cross-section. 0 when released. */
  attachment_area_mm2: number;
  /** True when no filled path joins the part to the sheet
   * except through tabs. */
  released: boolean;
  /** Uniform extra stock above the part top with no facing op
   * in the job (mm³) — the facing allowance. Always 0 since
   * V4.14: the classifier emits facing whenever the stock is
   * thicker than the part, so uncut stock above the part top
   * is FAIL (stock_extra_above), not an allowance. Retained
   * for compatibility with stored validation sections. */
  facing_allowance_mm3: number;
  /** A tab the sim cut through (loop, arc position, centre),
   * or null. */
  tab_destroyed: { loop: number; s_mm: number; x_mm: number; y_mm: number } | null;
  /** Free text: the failure signature / the allowance note. */
  note: string | null;
}

/** The job's stock-validation section (F10), written beside
 * `sim` in job.json by `camwise sim --verify` once check A
 * passes. A failed check A is never diagnosed by B, so the
 * section is null then. */
export interface ValidationSection {
  /** No FAIL verdicts. expected_extra still posts (with the
   * extra stock listed); fail never posts. */
  ok: boolean;
  verdict: "pass" | "expected_extra" | "fail";
  tolerance_mm: number;
  parts: ValidationPartResult[];
}

/** One named side-B sim failure (v428sidebsimverify, F2d):
 * the code an agent acts on, with the location in the
 * side-A sheet frame when the failure has one. */
export interface SideBSimFailure {
  code: string;
  message: string;
  part: string | null;
  layer: string | null;
  x_mm: number | null;
  y_mm: number | null;
}

/** The cross-flip residual (v428sidebsimverify): bottom
 * features probed against the simulated stock interval,
 * plus the check-B oopsie/extra volumes both sides. */
export interface SideBSimResidual {
  features_checked: number;
  probes: number;
  failed_probes: number;
  gouge_mm3: number;
  leftover_mm3: number;
  worst_gouge_mm: number;
  worst_leftover_mm: number;
}

export interface SimSection {
  /** Side-B sim verdict (v428sidebsimverify, F2d): present
   * only on a job with bottom census / side-B operations.
   * The stock is simulated across the flip (side A top
   * cuts, mirrored frame, side B bottom cuts on the
   * interval grid) and check B runs on the result against
   * the STEP-derived solid both sides — verdict "pass"
   * only when both sides verify, "fail" with named
   * failures otherwise. "residual" is the pre-F2d shape
   * (check B not run), still readable on stored jobs; it
   * never opens the verified gate. */
  side_b_sim?: {
    verdict: "pass" | "fail" | "residual";
    reason: string;
    failures?: SideBSimFailure[];
    residual?: SideBSimResidual;
    /** Per-sheet cross-flip verdicts (v428sheetsidebsim):
     * present only on a multi-sheet two-sided job — check B
     * ran per sheet, never superimposed; absent (and the
     * section byte-identical) on single-sheet jobs. */
    sheets?: {
      sheet: number;
      verdict: "pass" | "fail";
      failures: SideBSimFailure[];
      residual: SideBSimResidual;
    }[];
  };
  pitch_mm: number;
  pitch_coarse: boolean;
  coarse_reason: string | null;
  stock: SimStock;
  checkpoints: SimCheckpoints;
}

/** One tool-cylinder/clamp-box overlap (v428clampcollision,
 * COa): the named failure an agent acts on — which clamp
 * (id repeats across a job, so index + centre identify it),
 * which move, which layer. Clearance is XY distance minus
 * tool radius over the tip-at/below-clamp-top portion;
 * negative is the overlap depth. */
export interface ClampCollisionEntry {
  clamp_id: string;
  clamp_index: number;
  clamp_x_mm: number;
  clamp_y_mm: number;
  clamp_sheet: number | null;
  move_index: number;
  type: "rapid" | "feed" | "arc";
  operation: string;
  layer: string;
  tool_id: string;
  tool_dia_mm: number | null;
  clearance_mm: number;
}

/** The clamp-collision section, written beside `sim` /
 * `validation` by `camwise sim --verify` when the job carries
 * placed clamps. A "fail" verdict never posts: cmdSim strips
 * the sim fingerprint and throws `clamp_collision`, exactly as
 * a check B fail. Absent on jobs with no placed clamps. */
export interface ClampCollisionSection {
  verdict: "pass" | "fail";
  clamps_checked: number;
  moves_checked: number;
  collision_count: number;
  min_clearance_mm: number | null;
  collisions: ClampCollisionEntry[];
}

/** One holder-cylinder overlap (v428holdercollision, COb):
 * the holder body (radius holder_dia_mm/2, bottom face at
 * tip_z + holder_length_mm) against a clamp box or the
 * stock top/footprint. Clearance is signed: negative is
 * overlap; the section's min_clearance_mm is the smallest
 * signed clearance over every move (vertical gap when the
 * holder passes over the box, XY gap when beside it). */
export interface HolderCollisionEntry {
  target: "clamp" | "stock_top";
  clamp_id: string | null;
  clamp_index: number | null;
  clamp_x_mm: number | null;
  clamp_y_mm: number | null;
  clamp_sheet: number | null;
  move_index: number;
  type: "rapid" | "feed" | "arc";
  operation: string;
  layer: string;
  tool_id: string;
  holder_dia_mm: number;
  holder_length_mm: number;
  clearance_mm: number;
}

/** The holder-collision section, written beside `sim` by
 * `camwise sim --verify` when the chosen plan's tools carry
 * holder dims and (clamps are placed or a stock collision
 * fired). A "fail" verdict never posts: cmdSim strips the
 * sim fingerprint and throws `holder_collision`. Absent on
 * pre-slice jobs with no holder data (byte-identical). */
export interface HolderCollisionSection {
  verdict: "pass" | "fail";
  clamps_checked: number;
  moves_checked: number;
  tools_checked: number;
  tools_without_holder: string[];
  collision_count: number;
  clamp_collision_count: number;
  stock_collision_count: number;
  min_clearance_mm: number | null;
  min_clamp_clearance_mm: number | null;
  min_stock_clearance_mm: number | null;
  collisions: HolderCollisionEntry[];
}

/** One library as snapshotted into the job at plan time: its
 * load status, hash, and contents when loaded. Best-effort:
 * a missing file is "unavailable", a file that fails
 * validation is "invalid" — the snapshot records what the
 * job actually ran against, including the gaps. */
export interface LibraryEntry {
  status: "loaded" | "unavailable" | "invalid";
  sha256?: string;
  version?: number | null;
  contents?: unknown;
  detail?: string;
}

/** What the job ran against, frozen at plan time (mldxf.py
 * _build_config_snapshot): the precedence list, the
 * effective z_zero + its source, the CLI flags, the --config
 * file (path + sha256 + contents, or null), the home, one
 * LibraryEntry per library file, and notes. The cli_flags
 * are the flags the run was given (mode, only, min_tool,
 * material, plan, auto, parts, path). */
export interface ConfigSnapshot {
  precedence: string[];
  z_zero: ZZero;
  z_zero_source: string;
  /** The sheet's grain direction (V4.21a), resolved from the
   * --config file — the same value as job.grain_direction.
   * ABSENT when no grain was supplied (the V4.17
   * conditional-emission pattern): a job without grain keeps
   * its snapshot byte-identical to before. */
  grain_direction?: GrainDirection;
  /** The per-layer cut direction (F11), resolved from the
   * --config file — the same value as job.cut_direction.
   * ABSENT when no direction was supplied (the V4.17
   * conditional-emission pattern): a job without a
   * configured direction keeps its snapshot byte-identical
   * to before. */
  cut_direction?: CutDirection;
  /** Per-part grain constraint (v428grainconstraint),
   * resolved from the --config file. ABSENT when no
   * part_grain was supplied, so other snapshots are
   * byte-identical. */
  part_grain?: Record<string, PartGrain>;
  /** Stock-zero probe config (v428stockprobe), resolved
   * from the --config file else home preferences. ABSENT
   * when no probe was configured, so other snapshots are
   * byte-identical. */
  stock_probe?: StockProbeConfig;
  /** Flip re-register probe config (v428flipprobe), resolved
   * like stock_probe. ABSENT when not opted in. */
  flip_probe?: FlipProbeConfig;
  cli_flags: Record<string, unknown>;
  config_file: { path: string; sha256: string; contents: unknown } | null;
  home: string | null;
  libraries: Record<string, LibraryEntry>;
  notes: string[];
}

/** One output file recorded in the job (path + hash). */
export interface JobOutput {
  file: string;
  sha256: string;
}

/** The material the job was told to fit on (--material), or null
 * when the layout chose the suggested sheet. */
export interface MaterialSpec {
  x: number;
  y: number;
  thickness: number;
}

/** The recorded answer to an AUTO-ORIENT AMBIGUOUS question
 * (B15, V4.25). `part` is the part the question was asked
 * about (auto-orient analyzes solids[0] only); `question` is
 * the analysis's notes; `options` are the choices the
 * ambiguity offered; `choice` is the recorded answer, null
 * when none was given; `applied` is orientSolid's applied
 * descriptions when a rotation/flip ran, null when the solid
 * stayed as-is (a guess, or an explicit "as-is"). */
export interface OrientationChoiceRecord {
  part: string;
  question: string;
  options: string[];
  choice: string | null;
  applied: string[] | null;
}

/** A job (job.json, job_version 2 at plan time, 3 once
 * toolpaths are present). Fields are present once the
 * stage that writes them has run; the nulls below are the
 * not-yet-run shape — classify() (V4.4) writes the job with
 * workholding / suggested_material / spacing / config_snapshot /
 * machine_profile null (the stages that own them — guides,
 * layout, the CLI — have not run yet) and toolpaths / sim null
 * before their stages. registration_pins and usable_area_mm
 * take their shapes from the ports that own them (two-sided
 * parts, BRA-13, and the layout port, V4.6). */
export interface Job {
  job_version: JobVersion;
  job_id: string;
  cli_version: string;
  created_at: string;
  source_step: string;
  source_step_sha256: string;
  units: "mm";
  clamp_margin_mm: number;
  /** Null until the CLI (V4.7) records the config it ran under. */
  config_snapshot: ConfigSnapshot | null;
  /** The job's Z-zero, resolved by the CLI from the config
   * (same value as config_snapshot.z_zero when that exists). */
  z_zero: ZZero;
  /** The sheet's grain direction (V4.21a) — "x" if the grain
   * runs along the sheet's X axis, "y" if along Y.
   * User-supplied per sheet in the --config file; ABSENT when
   * no grain was supplied (the V4.17 conditional-emission
   * pattern), so a job without grain is byte-identical to
   * before. The orient search (b) scores against this. */
  grain_direction?: GrainDirection;
  /** The per-layer cut direction (F11) — "climb" or
   * "conventional". User-supplied per job in the --config
   * file; ABSENT when unconfigured (the V4.17
   * conditional-emission pattern), so a job without a
   * configured direction is byte-identical to before. The
   * planner carries this onto every plan layer it emits. */
  cut_direction?: CutDirection;
  material: MaterialSpec | null;
  parts: PartInfo[];
  /** Parts that did not fit the given material (B8, V4.25):
   * per-part fit failures (no orientation fits the material,
   * or the searched footprint exceeds the usable area) exclude
   * the part instead of failing the whole run; the job is the
   * fitting parts, and this names the rest with the reason
   * each does not fit. ABSENT when nothing was excluded (the
   * V4.17 conditional-emission pattern), so a job without
   * exclusions is byte-identical to before. The single-part
   * path never sets it (one part that does not fit is still a
   * hard fit_error); all parts excluded is still a hard
   * fit_error, never an empty job. */
  excluded_parts?: ExcludedPart[];
  layers: JobLayer[];
  layout: LayoutPlacement[];
  /** F1 slice (a): the sheet assignment when the job did not
   * fit one sheet (the given material, or the configured bed
   * when no material was given) and layout() split it across
   * sheets. ABSENT on a single-sheet job (the V4.17
   * conditional-emission pattern), so a job that fits one
   * sheet is byte-identical to before. When present,
   * suggested_material is the largest per-sheet suggestion
   * (the sheet size to buy, one per sheet) and each layout
   * placement carries its sheet index. */
  sheets?: SheetLayout[];
  /** F3: both priced thickness options when the parts span
   * two or more thicknesses and no material was given (the
   * operator has not chosen stock yet). ABSENT on a
   * single-thickness job, an explicit-material job (stock
   * already chosen), and a multi-sheet job (the split already
   * assigns per-sheet stock) — those jobs are byte-identical
   * to before. `choice` is null: no silent default. */
  thickness_options?: ThicknessOptions;
  /** Grain constraint (v428grainconstraint): the constrained
   * parts, their axis, and the yield cost vs the
   * unconstrained pack. ABSENT when no part is constrained
   * (no part_grain, or every match "none") — those jobs are
   * byte-identical. */
  grain_constraint?: GrainConstraintRecord;
  /** True-shape nesting adjudication (v428trueshapenest,
   * default adjudication v428nestdefault): present when
   * layout() packed side-by-side and either the run opted
   * in (true_shape_nesting: true — record always, incl.
   * shelf-stands) or the default adjudication chose the
   * nested layout (defaulted: true). Explicit false,
   * single-part, scene, and default no-win jobs carry no
   * record and stay byte-identical shelf. `chosen` is the
   * layout actually written;
   * nesting is chosen on the combined area+motion
   * criterion (v428nestmotion, see NestingMotion; area-only
   * fallback named when motion is unpriceable), otherwise
   * the shelf layout stands and `reason` names why,
   * including the forgone area or motion (never silently
   * worse). `polygons` are the placed
   * outer outlines in usable-area coordinates of each
   * part's sheet (present only when chosen is true_shape)
   * — plan()'s polygon-aware spacing re-check reads them,
   * since interlocked bboxes overlap. */
  nesting?: NestingRecord;
  /** Stock-zero probe config (v428stockprobe): present only
   * when the run opted in (config stock_probe) — absent is
   * no probe program and byte-identical outputs. The post
   * reads it at `camwise gcode` time; the snapshot carries
   * the same value. */
  stock_probe?: StockProbeConfig;
  /** Posted probe programs (v428stockprobe), one per sheet,
   * recorded by `camwise gcode` beside the cutting entries.
   * ABSENT until a probe-configured job posts. */
  stock_probe_programs?: StockProbeProgramRecord[];
  /** Flip re-register probe config (v428flipprobe): present
   * only when opted in — absent is byte-identical. */
  flip_probe?: FlipProbeConfig;
  /** Posted re-register programs, one per two-sided sheet.
   * ABSENT until a flip-probe job posts. */
  flip_probe_programs?: FlipProbeProgramRecord[];
  /** Null until layout() (V4.6) records the spacing it used. */
  spacing: Spacing | null;
  /** Null until layout() (V4.6) suggests the packed sheet. */
  suggested_material: SuggestedMaterial | null;
  tool_plan: ToolPlan;
  toolpaths: ToolpathSet | null;
  /** Null until guides() (V4.8) places the clamps. */
  workholding: Workholding | null;
  gcode: GcodeStamp[];
  sim: SimSection | null;
  /** Null until `camwise sim --verify` runs check B (F10)
   * after check A passes. */
  validation: ValidationSection | null;
  /** The clamp-collision verdict (v428clampcollision, COa):
   * present only after `camwise sim --verify` on a job with
   * placed clamps; absent otherwise (byte-identical). */
  clamp_collision?: ClampCollisionSection;
  /** The holder-collision verdict (v428holdercollision,
   * COb): present only after `camwise sim --verify` on a
   * job whose plan tools carry holder dims; absent
   * otherwise (byte-identical). */
  holder_collision?: HolderCollisionSection;
  flags: string[];
  /** The recorded answer to an AUTO-ORIENT AMBIGUOUS question
   * (B15, V4.25): which side the user chose up, or null when
   * no choice was given (the run's as-is classification is
   * then a labeled guess, not a decision). ABSENT when
   * auto-orient was not ambiguous (the V4.17
   * conditional-emission pattern), so a job without an
   * ambiguous orientation is byte-identical to before. */
  orientation_choice?: OrientationChoiceRecord;
  cut_order: string[];
  inputs_embedded: boolean;
  /** The flip-registration plan (v428flipreg, F2b): present
   * only when a part carries bottom_features; ABSENT on a
   * one-sided job. layout() computes it against the parts,
   * guides() finalises it against the placed clamps. */
  flip_registration?: FlipRegistration;
  registration_pins: unknown;
  usable_area_mm: unknown;
  /** Null until the CLI (V4.7) records the machine profile. */
  machine_profile: Machine | null;
  outputs: JobOutput[];
  /** Design -> Job Prep handoff provenance (V5.9,
   * lib/app/design_handoff.ts): present only on a job sent
   * from a verified design; ABSENT on a directly planned
   * job (byte-identical to before). program_revision is
   * sha256 of the .brep.ts program bytes, or the STEP hash
   * for an unedited loaded STEP. A later design edit never
   * rewrites this record — designHandoffStatus compares it
   * against the source as it stands and names a newer
   * revision instead of silently changing the job. */
  design_handoff?: DesignHandoffRecord;
  /** V-carve inlay plug split provenance (v428inlayplugjob,
   * VCc, lib/app/inlay_plug_job.ts): present only on the two
   * jobs a vcarve.inlay plan split into — the female pocket
   * job and its sibling plug job; ABSENT on every unpaired
   * job (byte-identical). Recorded both ways so either setup
   * names the other; pair_sha256 hashes the source STEP
   * hash, both job ids, the parameters, and both sides'
   * layer bboxes/depths (a job.json cannot carry its own
   * byte hash, so the pair content is the fingerprint). */
  inlay_pair_job?: InlayPairJobRecord;
}

/** The VCc inlay split provenance record (see
 * Job.inlay_pair_job). female_job_dir / plug_job_dir are
 * sibling dir names (the two jobs sit side by side), so the
 * pair survives the parent folder moving. */
export interface InlayPairJobRecord {
  role: "female" | "plug";
  pair_id: string;
  pair_sha256: string;
  female_job_id: string;
  plug_job_id: string;
  female_job_dir: string;
  plug_job_dir: string;
  female_layers: string[];
  male_layers: string[];
  /** Plug profile-cut layers (v428plugprofilecut): one
   * `<base>_PLUG_PROFILE` per male plug, flown last with
   * tabs on the plug job to release each plug from plug
   * stock. */
  plug_profile_layers: string[];
  parameters: {
    glue_gap_mm: number;
    start_depth_mm: number;
    plug_stock_mm: number;
  };
  pairs: {
    female_layer: string;
    male_layer: string;
    /** This pair's plug profile-cut layer on the plug job
     * (v428plugprofilecut). */
    plug_profile_layer: string;
    pocket_depth_mm: number;
    proud_mm: number;
    /** Multi-part split only (VCd, v428inlaymultipart):
     * the part this pair belongs to, glue/start measured
     * per part, and the female opening / original male /
     * nested plug bboxes (plug fit = male inset from
     * female by the glue gap; plug bbox is its nested
     * placement on the plug sheet). Absent single-part. */
    part?: string;
    glue_gap_mm?: number;
    start_depth_mm?: number;
    female_bbox_mm?: [number, number, number, number] | null;
    male_bbox_mm?: [number, number, number, number] | null;
    plug_bbox_mm?: [number, number, number, number] | null;
    /** Multi-sheet female only (VCf, v428inlaymultisheet):
     * the female sheet (0-based, into female_sheets /
     * Job.sheets) this pair's pocket is cut on — the plug
     * job is one flat sheet for every female sheet, so this
     * names which sheet each plug seats into. Absent on a
     * one-sheet female job. */
    female_sheet?: number;
  }[];
  /** Multi-sheet female only (VCf): the female job's sheet
   * assignment as split (index, parts, per-sheet material)
   * — sheets/layout ride the female job unchanged, one
   * plug job carries every sheet's plugs. Absent one-sheet. */
  female_sheets?: {
    index: number;
    parts: string[];
    material: MaterialSpec;
  }[];
  /** Flip/two-sided female only (VCf): flip registration
   * was ready on these female sheets (0-based) at split —
   * side-B work stays on the female job, the plug job is
   * one-sided. A refused datum never splits. Absent on a
   * one-sided female job. */
  female_flip?: {
    status: "ready";
    sheets: number[];
  };
  /** Multi-part split only (VCd): the female job is the
   * multi-part sheet (female_parts in layout order) and
   * the plug job is a flat nested sheet at these
   * placements. Absent on the single-part VCc split.
   * VCe (v428plugnest): the plug pack adjudicates
   * true-shape nesting against the shelf/bbox pack on
   * plug stock area — chosen names the winner, shelf /
   * nested carry both candidate sheet areas (nested null
   * when infeasible), reason names the forgone side,
   * grain-constrained parts held rotation 0/180 and
   * bbox-fallback outlines are named, and placements
   * carry their quadrant rotation. */
  multipart?: boolean;
  female_parts?: string[];
  plug_layout?: {
    sheet_mm: [number, number];
    margin_mm: number;
    gap_mm: number;
    chosen: "true_shape" | "shelf";
    shelf: {
      sheet_mm: [number, number];
      area_mm2: number;
      raw_sheet_mm: [number, number];
      fits_material?: boolean;
    };
    nested: {
      sheet_mm: [number, number];
      area_mm2: number;
      raw_sheet_mm: [number, number];
      fits_material?: boolean;
    } | null;
    reason: string;
    grain_constrained_parts?: string[];
    bbox_fallback_layers?: string[];
    placements: {
      male_layer: string;
      part: string;
      x_mm: number;
      y_mm: number;
      w_mm: number;
      d_mm: number;
      rotate_z_deg: number;
    }[];
  };
}

/** The V5.9 handoff provenance record (see Job.design_handoff). */
export interface DesignHandoffRecord {
  kind: "program" | "step";
  program_id: string;
  source: string;
  program_revision: string;
  step_path: string;
  step_sha256: string;
  part_name: string | null;
  anchor_id: string | null;
  author: string;
  sent_at: string;
}
