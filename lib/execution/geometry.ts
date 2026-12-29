#!/usr/bin/env bun
// execution/geometry.ts — re-homed from ts/geometry.ts in V4.10, no logic change.
// V3.3 layer geometry for the 3D view (Bun-runnable).
//
// Reads ONLY job-dir files: job.json (layers with part /
// start_depth / cut_depth / floor_z, parts with z_top) and the
// job's root DXF (layer outlines). It NEVER touches Python
// internals, the classifier, or the planner. It prints exactly
// one JSON object on stdout (progress on stderr) and writes
// nothing: the Python CLI (`camwise geometry`) is the shell over
// it, and the API reaches it 1:1 as GET /api/jobs/:id/geometry.
//
//   bun ts/geometry.ts <job-dir> [--json]
//   -> {"ok": true, "job_id": ..., "dxf": ..., "layers": [...], "bounds": {...}}
//   -> {"ok": false, "error": "<named>", "message": "..."} (exit 1/2)
//
// One entry per job.json layer, in job order. Each entry carries
// the DXF loops of that layer as sampled points (arcs sampled at
// 5 deg from the true circle — the plane is a line rendering of
// the DXF outline, so sampling is exact enough; the TOOLPATH arcs
// are the ones that must stay first-class, and they do — they
// never pass through here) plus the plane's Z depths, derived
// from the job (V3_SCOPE.md §4.3: one plane per DXF layer, at
// that layer's Z depth):
//   z_top_mm    = part z_top - start_depth   (the cut's top;
//                 the stock top for a facing layer — B16, it
//                 cuts from the stock top down to the part top)
//   z_bottom_mm = floor_z when the job records one, else
//                 z_top_mm - cut_depth
// Single-part jobs (parts: null, top-level z_top, layers with no
// `part` field) normalise to one implicit part, exactly as the
// V3.1 generator does (ts/toolpaths.ts).
//
// The loader is also importable: `loadJobGeometry(jobDir)` returns
// the same layers with their assembled Loop objects (not just
// sampled points), for the V3.4 headless verifier (ts/sim_verify.ts),
// which rasterises the loops against the simmed stock. The CLI
// entry point runs only under `import.meta.main`, so importing
// this module never runs the CLI.
//
// Named errors mirror the generator's: job_not_found (no job dir
// / no job.json), dxf_not_found / dxf_ambiguous (the root-DXF
// discovery rule is the generator's: prefer <job-dir>.dxf, else
// the single .dxf), layer_missing_in_dxf (a job layer with no
// entities in the DXF — a real defect, never an empty plane).
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, basename } from "node:path";
import {
  decodeDxfBytes, parseDxf, entitiesToSegs, parseLwpl, appendLwplSegs, assemble,
  loopPoints, areaOf,
} from "../geometry/index.ts";
import type { Loop, FinishSurface, PartialChamferSpan, PartialRoundoverSpan, DogboneReliefRecord, DogboneCensus, EngravingRecord } from "../geometry/index.ts";
import { mirrorEngravingRecord, mirrorPartialChamferSpan, mirrorPartialRoundoverSpan, partialSpanContourError, validateFinishBoundary, validateFinishConstantScallop, validatePartialSpan, validatePartialRoundoverSpan, partialRoundoverContourError, validateDogboneCensus, validateDogboneRelief, dogboneCornerOnLoops, validateEngravingRecord } from "../geometry/index.ts";
import { stockTopMm } from "./stock_top.ts";
import { bottomOutlineLoops, mirrorBottomOutline, mirrorFootprint, mirrorPoint, pocketFloorPassCount, roundoverPassCount, roundoverRadiusBitPlacement, validateThreadMillingRecord, threadOpeningOffsetMm, validateKeyholeSlotRecord, validateTslotGrooveRecord, validateDovetailGrooveRecord, validateFlutingGrooveRecord, validateDadoGrooveRecord, validateMortiseEdgeRecord, validateTenonEdgeRecord, validateBiscuitSlotRecord, validatePocketScrewRecord, validateHingeCupRecord, validateCamLockRecord, validateShelfPinRecord, validateVentSlotRecord, validateOrringGrooveRecord, validateKerfBendRecord, validatePencilTraceRecord, validateWaterlineRecord, validateFlowlineRecord, validatePeckDrillRecord, validateHelicalBoreRecord, validateTrochoidalSlotRecord, validateLeadInOutRecord, validateRampEntryRecord, validatePlungeRoughingRecord, SpiralFinishRecord, validateSpiralFinishRecord, FlatlandFinishRecord, validateFlatlandFinishRecord, validateCommonLineRecord, validateFoldVgrooveRecord, validateOgeeEdgeRecord, validateCoveEdgeRecord, ogeeMiterPairingProblem, coveMiterPairingProblem, validateBeadEdgeRecord, beadMiterPairingProblem, validateThumbnailEdgeRecord, thumbnailMiterPairingProblem, validateAstragalEdgeRecord, astragalMiterPairingProblem, validateOvoloEdgeRecord, ovoloMiterPairingProblem, validateScotiaEdgeRecord, scotiaMiterPairingProblem, cavettoMiterPairingProblem, validateCavettoEdgeRecord, validateTonguegrooveEdgeRecord, tonguegrooveCornerPairingProblem, validateFingerjointEdgeRecord, validateHalflapEdgeRecord, halflapCornerPairingProblem, fingerjointCornerPairingProblem, validateBridleEdgeRecord, bridleCornerPairingProblem, validateRabbetEdgeRecord, rabbetCornerPairingProblem, validateSpotDrillRecord, validateReamerFinishRecord, validateRigidTappingRecord, validateOnionSkinRecord } from "../model/index.ts";
import type { BottomOutline, KeyholeSlotRecord, ThreadMillingRecord, TslotGrooveRecord, DovetailGrooveRecord, FlutingGrooveRecord, DadoGrooveRecord, MortiseEdgeRecord, TenonEdgeRecord, BiscuitSlotRecord, PocketScrewRecord, HingeCupRecord, CamLockRecord, ShelfPinRecord, VentSlotRecord, OrringGrooveRecord, KerfBendRecord, PencilTraceRecord, WaterlineRecord, FlowlineRecord, PeckDrillRecord, HelicalBoreRecord, TrochoidalSlotRecord, LeadInOutRecord, RampEntryRecord, PlungeRoughingRecord, CommonLineRecord, FoldVgrooveRecord, OgeeEdgeRecord, CoveEdgeRecord, BeadEdgeRecord, ThumbnailEdgeRecord, AstragalEdgeRecord, OvoloEdgeRecord, ScotiaEdgeRecord, FlipRegistration, FlipSheetPlan, CavettoEdgeRecord, TonguegrooveEdgeRecord, FingerjointEdgeRecord, HalflapEdgeRecord, BridleEdgeRecord, RabbetEdgeRecord, SpotDrillRecord, ReamerFinishRecord, RigidTappingRecord, OnionSkinRecord } from "../model/index.ts";
import type { Pt, Seg } from "../geometry/index.ts";

// Round to 0.001 mm for deterministic output; normalise -0 to 0.
const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return Object.is(v, -0) ? 0 : v;
};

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
function isNamed(e: unknown): e is NamedError {
  return e instanceof NamedError;
}
function num(v: unknown, name: string): number {
  if (typeof v !== "number" || !Number.isFinite(v)) {
    fail("job_invalid", `job.json: ${name} is not a finite number (got ${JSON.stringify(v)})`);
  }
  return v;
}

// The stock top: the given material's thickness, else the tallest
// CUT part's z_top — the rule lives in lib/execution/stock_top.ts
// (B7: an uncuttable part never sets the board, and the suggested
// material never sets it either). A facing layer's cut top is this
// number (B16); every other layer's cut top is the part top.

export type JobLayerGeometry = {
  layer: string;
  operation: string | null;
  part: string | null;
  z_top_mm: number;
  z_bottom_mm: number;
  /** Floor-fillet radius (mm) the classifier detected at this
   * layer's floor-wall junction (the pocket's est
   * floor_fillet_radius_mm), or null when the floor meets the
   * wall sharp. The stock validator models the fillet in the
   * intended solid — without it a bull-nose fillet reads as
   * extra stock above the sharp floor (V4.17). */
  floor_fillet_radius_mm?: number | null;
  /** Assembled DXF loops (arcs as true arcs — sample with
   * loopPoints() from ./offset.ts; the verifier rasterises them). */
  loops: Loop[];
  /** V4.15: the sculpted surface a finish layer cuts — the
   * layer has no DXF loops (loops is []), its geometry is
   * this NURBS payload. Absent for every other layer. */
  surface?: FinishSurface;
  /** Setup (v428sidebtoolpaths): present only on a
   * two-sided job — loops are in that setup's frame
   * (side-B loops mirrored through the flip datum). */
  side?: "A" | "B";
  /** Cross-flip overlay form (side_b_sim): this layer's
   * loops/Z were transformed back from the flipped
   * side-B frame into the side-A frame (z_bottom is the
   * design-frame start depth, z_top the design ceiling
   * for a bottom feature). Absent on loaded geometry —
   * the sim_validate bottom-void forms key on it, never
   * on a Z heuristic a deep bottom feature could spoof. */
  transformed_from_side_b?: boolean;
  /** Inlay pair role (v428inlaypair): from the layer est's
   * inlay_pair record. The male plug is declared separate
   * plug stock — sim-verify excludes its ops from the
   * female stock sim and the stock overlay voids no male
   * geometry in the female solid. Absent unpaired, and
   * absent on a VCc plug-role job (v428inlayplugjob): there
   * the male layer IS this job's stock, so it simulates and
   * voids like any v-carve layer. */
  inlay_role?: "female" | "male";
  /** VCc plug job (v428inlayplugjob): this male layer is the
   * plug job's own stock. Its outline sits start_depth below
   * the plug top, so the V-bit cone nicks the waste frame
   * outside the outline up to the plug top — the sim checks
   * model that intended surface extension (fillVCarve band /
   * overlay void expansion) instead of reading it as gouge.
   * Absent on every other layer. */
  inlay_plug?: boolean;
  /** Modeled edge chamfer (v428chamferdetect): the
   * validated est.chamfer_edge record on a chamfer layer —
   * measured width/height + tip margin. The layer loops
   * are the chamfer's edge contour (mirrored for a bottom
   * chamfer on side B); z_top_mm is the face plane the
   * chamfer meets and z_bottom_mm the tip plane.
   * Absent when the record is missing/hostile (the sim
   * then fails the layer by name, never guesses). */
  chamfer?: {
    width_mm: number; height_mm: number; tip_margin_mm: number;
    edge?: "top" | "bottom"; ring?: "outer" | "pocket";
    // Partial span (v428partialarcchamfer): validated
    // measured span + ring centre/radii for an arc span.
    // A present-but-hostile partial record makes the
    // whole chamfer record absent (sim fails by name),
    // never a full-chamfer fallback.
    partial?: PartialChamferSpan;
    centre_mm?: [number, number];
    contour_radius_mm?: number;
    wall_radius_mm?: number;
    included_angle_deg?: number;
  };
  /** Modeled hole countersink (v428countersinkfly): the
   * validated est.countersink record on a countersink
   * layer — hole/top dia, cone depth, included angle,
   * apex depth. The layer loops are the cone top
   * circles; z_top_mm is the part top and z_bottom_mm
   * the cone bottom (floor_z). Absent when the record
   * is missing/hostile (the sim then fails the layer
   * by name, never guesses). */
  countersink?: {
    hole_dia_mm: number; top_dia_mm: number; depth_mm: number;
    included_angle_deg: number; apex_depth_mm: number;
    edge?: "bottom" | "pocket_floor" | "bottom_pocket_floor";
    opening_z_mm?: number;
  };
  /** Modeled edge roundover (v428roundoverfly top,
   * v428bottomedgesideb bottom,
   * v428pocketholeroundover pocket-top/hole-edge):
   * validated est.roundover record on a roundover
   * layer. Loops are the edge contour (mirrored for a
   * bottom roundover on side B; the opening contour
   * for an internal edge, design arc inside it);
   * z_top_mm is the face plane the roundover meets.
   * Internal records carry measured depth/clearance
   * (+ through for a thru hole). Absent when
   * missing/hostile (sim fails by name, never
   * guesses). */
  roundover?: {
    radius_mm: number; ball_dia_mm?: number;
    scallop_mm: number; passes: number;
    edge?: "top" | "bottom" | "pocket_top" | "hole" |
      "bottom_pocket_top" | "bottom_hole" | "pocket_floor" | "island_top" | "island_base";
    depth_mm?: number; clearance_mm?: number;
    through?: boolean;
    route?: "ball-nose" | "radius-bit";
    radius_bit?: { radius_mm: number; dia_mm: number };
    radius_tolerance_mm?: number;
    /** Partial internal span (v428partialinternal-
     * roundover), validated against the opening loop. */
    partial?: PartialRoundoverSpan;
  };
  /** Dogbone/T-bone relief (v428dogbonerelief): the
   * validated plan record + census on a pocket/profile
   * layer (mirrored into the side-B frame for a deferred
   * profile). The sim declares exactly these discs as
   * intended removal; anything beyond still fails.
   * Absent when no relief was planned. */
  dogbone?: { record: DogboneReliefRecord; census: DogboneCensus };
  /** Present-but-hostile relief record: the sim fails
   * the layer by this name, never guesses a disc. */
  dogbone_hostile?: string;
  /** Internal thread milling (v428threadmilling top,
   * v428bottomthreadmilling bottom): the validated
   * est.thread_milling record on a thread layer — named
   * thread, measured hole, thread start/depth/turns,
   * recorded thread mill; a bottom record carries
   * edge="bottom" + handedness. The layer loops are the
   * major-diameter circles (mirrored for side B);
   * z_top_mm/z_bottom_mm are the thread band in the
   * setup frame (runout pitch past the band rides the
   * record). Absent when the record is missing/hostile
   * or its edge disagrees with the planned setup (the
   * sim then fails the layer by name, never guesses). */
  thread_milling?: ThreadMillingRecord;
  /** Modeled engraving groove (v428engraving top,
   * v428bottomengraving bottom): the validated groove
   * record on an engraving layer, mirrored into the
   * flipped frame for a bottom groove on side B. The
   * sim declares exactly this groove as intended
   * removal; anything beyond still fails. */
  engraving?: EngravingRecord;
  /** Present-but-hostile engraving record: the sim
   * fails the layer by this name, never guesses. */
  engraving_hostile?: string;
  /** Modeled keyhole slot (v428keyholeslot): the
   * validated measured record on a keyhole layer,
   * entry/end centres mirrored into the flipped frame
   * for a bottom keyhole on side B. The sim declares
   * exactly the undercut capsule band as intended
   * removal; the lip above it stays intended material. */
  keyhole?: KeyholeSlotRecord;
  /** Present-but-hostile keyhole record: the sim fails
   * the layer by this name, never guesses. */
  keyhole_hostile?: string;
  /** Modeled T-slot groove (v428tslotgroove): the
   * validated measured record on a tslot layer,
   * entry/end centres mirrored into the flipped frame
   * for a bottom groove on side B. The sim declares
   * exactly the undercut capsule band as intended
   * removal; the lips above it stay intended material. */
  tslot?: TslotGrooveRecord;
  /** Present-but-hostile tslot record: the sim fails
   * the layer by this name, never guesses. */
  tslot_hostile?: string;
  /** Modeled dovetail groove (v428dovetailgroove): the
   * validated measured record on a dovetail layer,
   * entry/end centres mirrored into the flipped frame
   * for a bottom groove on side B. The sim declares
   * exactly the trapezoid volume as intended removal;
   * the angled walls above it stay intended material. */
  dovetail?: DovetailGrooveRecord;
  /** Present-but-hostile dovetail record: the sim
   * fails the layer by this name, never guesses. */
  dovetail_hostile?: string;
  /** Modeled fluting groove (v428flutinggroove): the
   * validated measured record on a fluting layer,
   * start/end centres mirrored into the flipped frame
   * for a bottom groove on side B. The sim declares
   * exactly the channel volume as intended removal;
   * the channel walls above it stay intended material. */
  fluting?: FlutingGrooveRecord;
  /** Modeled dado groove (v428dadoedge): the
   * validated measured record on a dado layer,
   * terminations mirrored into the flipped frame for
   * a bottom groove on side B. The sim declares
   * exactly the groove rectangle volume as intended
   * removal; floor/walls stay intended material. */
  dado?: DadoGrooveRecord;
  /** Present-but-hostile dado record: the sim fails
   * the layer by this name, never guesses. */
  dado_hostile?: string;
  /** Modeled closed mortise (v428mortiseedge): the
   * validated measured record on a mortise layer, end
   * walls mirrored into the flipped frame for a bottom
   * mortise on side B. The sim declares exactly the
   * mortise rectangle volume as intended removal;
   * floor/walls stay intended material. */
  mortise?: MortiseEdgeRecord;
  /** Present-but-hostile mortise record: the sim fails
   * the layer by this name, never guesses. */
  mortise_hostile?: string;
  /** Modeled tenon (v428tenonedge): the validated
   * measured record on a tenon layer, shoulder/tip
   * mirrored into the flipped frame for a bottom
   * cheek on side B. The sim declares exactly the
   * cheek rectangle volume as intended removal;
   * cheek/shoulder surfaces stay intended material. */
  tenon?: TenonEdgeRecord;
  /** Present-but-hostile tenon record: the sim fails
   * the layer by this name, never guesses. */
  tenon_hostile?: string;
  /** Modeled biscuit slot (v428biscuitslot): the
   * validated measured record on a biscuit layer, end
   * walls mirrored into the flipped frame for a bottom
   * biscuit on side B. The sim declares exactly the
   * biscuit rectangle volume as intended removal;
   * floor/walls stay intended material. */
  biscuit?: BiscuitSlotRecord;
  /** Present-but-hostile biscuit record: the sim fails
   * the layer by this name, never guesses. */
  biscuit_hostile?: string;
  /** Modeled pocket-screw slot (v428pocketscrew): the
   * validated measured record on a pocketscrew layer,
   * entry/seat/exit mirrored into the flipped frame
   * for a bottom slot on side B. The sim declares
   * exactly the stepped slot volume (head floor +
   * pilot floor) as intended removal; seat/floor/
   * walls stay intended material. */
  pocketscrew?: PocketScrewRecord;
  /** Present-but-hostile pocketscrew record: the sim
   * fails the layer by this name, never guesses. */
  pocketscrew_hostile?: string;
  /** Modeled hinge cup (v428hingecup): the validated
   * measured record on a hingecup layer, centre/pilots
   * mirrored into the flipped frame for a bottom cup
   * on side B. The sim declares exactly the cup disc
   * volume as intended removal; floor/wall stay
   * intended material. */
  hingecup?: HingeCupRecord;
  /** Present-but-hostile hinge cup record: the sim
   * fails the layer by this name, never guesses. */
  hingecup_hostile?: string;
  /** Modeled cam lock (v428camlock): the validated
   * measured record on a camlock layer, centre/bolts
   * mirrored into the flipped frame for a bottom housing
   * on side B. The sim declares exactly the housing disc
   * volume as intended removal; floor/wall stay
   * intended material. */
  camlock?: CamLockRecord;
  /** Present-but-hostile cam lock record: the sim
   * fails the layer by this name, never guesses. */
  camlock_hostile?: string;
  /** Modeled shelf-pin row (v428shelfpin): the
   * validated measured record on a shelfpin layer,
   * centres mirrored into the flipped frame for a
   * bottom row on side B. The sim declares exactly
   * the hole disc volumes as intended removal;
   * floor/wall stay intended material. */
  shelfpin?: ShelfPinRecord;
  /** Present-but-hostile shelf-pin record: the sim
   * fails the layer by this name, never guesses. */
  shelfpin_hostile?: string;
  /** Modeled fold V-groove (v428foldvgroove): the
   * validated measured record on a foldvgroove layer,
   * apex endpoints mirrored into the flipped frame for
   * a bottom groove on side B. The sim declares exactly
   * the V volume as intended removal; walls/skin stay
   * intended material. */
  foldvgroove?: FoldVgrooveRecord;
  /** Present-but-hostile fold record: the sim fails
   * the layer by this name, never guesses. */
  foldvgroove_hostile?: string;
  /** Modeled vent slot array (v428ventslot): the
   * validated measured record on a ventslot layer,
   * centres mirrored into the flipped frame for a
   * bottom array on side B. The sim declares exactly
   * the slot capsule volumes as intended removal;
   * lands/walls stay intended material. */
  ventslot?: VentSlotRecord;
  /** Present-but-hostile vent slot record: the sim
   * fails the layer by this name, never guesses. */
  ventslot_hostile?: string;
  /** Modeled O-ring groove (v428orringgroove): the
   * validated measured record on an orringgroove
   * layer, centre mirrored into the flipped frame for
   * a bottom groove on side B. The sim declares
   * exactly the annulus volume as intended removal;
   * floor/walls/island stay intended material. */
  orringgroove?: OrringGrooveRecord;
  /** Present-but-hostile O-ring groove record: the
   * sim fails the layer by this name, never guesses. */
  orringgroove_hostile?: string;
  /** Modeled kerf bend array (v428kerfbend): the
   * validated measured record on a kerfbend layer,
   * centres mirrored into the flipped frame for a
   * bottom array on side B. The sim declares exactly
   * the blind slot capsule volumes as intended removal;
   * lands/walls/skin stay intended material. */
  kerfbend?: KerfBendRecord;
  /** Present-but-hostile kerf bend record: the sim
   * fails the layer by this name, never guesses. */
  kerfbend_hostile?: string;
  /** Common-line shared edge (v428commonline): the
   * validated measured record on a commonline layer.
   * The sim declares exactly the kerf capsule volume
   * (tab bridges preserved) as intended removal; both
   * part surfaces stay intended material. */
  commonline?: CommonLineRecord;
  /** Present-but-hostile common-line record: the sim
   * fails the layer by this name, never guesses. */
  commonline_hostile?: string;
  /** Modeled pencil trace valley (v428penciltrace):
   * the validated measured record on a penciltrace
   * layer, contact line mirrored into the flipped
   * frame for a bottom valley on side B. The sim
   * declares exactly the valley opening volume as
   * intended removal; valley surfaces/lands stay
   * intended material. */
  penciltrace?: PencilTraceRecord;
  /** Modeled waterline crater (v428waterline): the
   * validated measured record on a waterline layer,
   * centre mirrored into the flipped frame for a
   * bottom crater on side B. The sim declares exactly
   * the crater opening volume as intended removal;
   * steep wall/floor/lands stay intended material. */
  waterline?: WaterlineRecord;
  /** Modeled flowline trough (v428flowline): the
   * validated measured record on a flowline layer,
   * centreline mirrored into the flipped frame for a
   * bottom trough on side B. The sim declares exactly
   * the trough opening volume as intended removal;
   * trough surface/lands stay intended material. */
  flowline?: FlowlineRecord;
  /** Present-but-hostile flowline record: the sim
   * fails the layer by this name, never guesses. */
  flowline_hostile?: string;
  /** Present-but-hostile waterline record: the sim
   * fails the layer by this name, never guesses. */
  waterline_hostile?: string;
  /** Present-but-hostile pencil trace record: the
   * sim fails the layer by this name, never guesses. */
  penciltrace_hostile?: string;
  /** Measured peck cycle (v428peckdrill): validated
   * record on a drill layer, centres mirrored for a
   * bottom hole on side B. Sim declares the drill disc
   * as before and checks the recorded cycle/tool. */
  peckdrill?: PeckDrillRecord;
  peckdrill_hostile?: string;
  /** Spot drill (v428spotdrill): validated record on
   * a spotdrill layer, centres mirrored for a bottom
   * hole on side B. Sim declares the spot cone (a
   * subset of the hole cylinder) and checks the
   * recorded tool/sequence. */
  spotdrill?: SpotDrillRecord;
  spotdrill_hostile?: string;
  /** Reamer finish (v428reamerfinish): validated
   * record on a reamerfinish layer, centres mirrored
   * for a bottom hole on side B. Sim declares the
   * final hole disc and checks the recorded reamer,
   * undersize drill and sequence. */
  reamerfinish?: ReamerFinishRecord;
  reamerfinish_hostile?: string;
  /** Rigid tapping (v428rigidtapping): validated
   * record on a rigidtapping layer, centres mirrored
   * for a bottom hole on side B. Sim declares the
   * major disc to the reversal depth and checks the
   * recorded tap, feed/spindle sync and sequence. */
  rigidtapping?: RigidTappingRecord;
  rigidtapping_hostile?: string;
  /** Helical bore (v428helicalbore): validated
   * record on a drill layer, centres mirrored for a
   * bottom bore on side B. Sim declares the bore
   * disc as before and checks the recorded helix. */
  helicalbore?: HelicalBoreRecord;
  helicalbore_hostile?: string;
  /** Trochoidal slot (v428trochoidalslot): validated
   * record on a pocket layer, slot rects mirrored for
   * a bottom slot on side B. Sim declares the pocket
   * void as before and checks loops/tool/engagement. */
  trochoidalslot?: TrochoidalSlotRecord;
  trochoidalslot_hostile?: string;
  /** Ramp entry (v428rampentry): validated record
   * on a pocket layer, pocket rects mirrored for a
   * bottom pocket on side B. Sim declares the pocket
   * void as before and checks entry angle/tool. */
  rampentry?: RampEntryRecord;
  rampentry_hostile?: string;
  /** Plunge roughing (v428plungeroughing): validated
   * record on a pocket layer, pocket rects mirrored
   * for a bottom pocket on side B. Sim declares the
   * pocket void as before and checks grid/allowance/
   * tool/sequence. */
  plungeroughing?: PlungeRoughingRecord;
  plungeroughing_hostile?: string;
  /** Spiral finish (v428spiralfinish): validated
   * record on a pocket layer, disc centres mirrored
   * for a bottom disc on side B. Sim declares the
   * pocket void as before and checks spiral/tool/
   * scallop. */
  spiralfinish?: SpiralFinishRecord;
  spiralfinish_hostile?: string;
  /** Flatland finish (v428flatlandfinish): validated
   * record on a pocket layer, flat rects mirrored
   * for a bottom flat on side B. Sim declares the
   * pocket void as before and checks raster/tool/
   * cusp/wall exclusion. */
  flatlandfinish?: FlatlandFinishRecord;
  flatlandfinish_hostile?: string;
  /** Profile lead-in/out (v428leadinout): validated
   * record on a profile layer, start/bbox/directions
   * mirrored for a side-B deferred profile. Sim
   * declares the profile kerf as before and checks
   * the tangent arcs/tool/overlap. */
  leadinout?: LeadInOutRecord;
  leadinout_hostile?: string;
  /** Onion-skin holding (v428onionskin): validated
   * record on a profile layer, bbox mirrored for a
   * side-B deferred profile. Sim declares the
   * profile kerf as before and checks skin/sever
   * sequence, tabs replaced, recorded tool. */
  onionskin?: OnionSkinRecord;
  onionskin_hostile?: string;
  /** Present-but-hostile fluting record: the sim
   * fails the layer by this name, never guesses. */
  fluting_hostile?: string;
  /** Modeled ogee edge (v428ogeeedge): the validated
   * measured record on an ogee layer, span endpoints +
   * outward normal mirrored into the flipped frame for
   * a bottom edge on side B. The sim declares exactly
   * the S-curve volume as intended removal; the curve
   * surface stays intended material. */
  ogee?: OgeeEdgeRecord;
  /** Present-but-hostile ogee record: the sim fails
   * the layer by this name, never guesses. */
  ogee_hostile?: string;
  /** Modeled cove edge (v428coveedge): the validated
   * measured record on a cove layer, span endpoints +
   * outward normal mirrored into the flipped frame for
   * a bottom edge on side B. The sim declares exactly
   * the concave curve volume as intended removal; the curve
   * surface stays intended material. */
  cove?: CoveEdgeRecord;
  /** Present-but-hostile cove record: the sim fails
   * the layer by this name, never guesses. */
  cove_hostile?: string;
  /** Modeled bead edge (v428beadedge): the validated
   * measured record on a bead layer, span endpoints +
   * outward normal mirrored into the flipped frame for
   * a bottom edge on side B. The sim declares exactly
   * the bead void volume (above the bead + recess
   * below it) as intended removal; the bead surface
   * stays intended material. */
  bead?: BeadEdgeRecord;
  /** Present-but-hostile bead record: the sim fails
   * the layer by this name, never guesses. */
  bead_hostile?: string;
  /** Modeled thumbnail edge (v428thumbnailedge): the
   * validated measured record on a thumbnail layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for a bottom edge on side B.
   * The sim declares exactly the thumbnail void
   * volume as intended removal; the crown surface
   * stays intended material. */
  thumbnail?: ThumbnailEdgeRecord;
  /** Present-but-hostile thumbnail record: the sim
   * fails the layer by this name, never guesses. */
  thumbnail_hostile?: string;
  /** Modeled astragal edge (v428astragaledge): the
   * validated measured record on an astragal layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for a bottom edge on side B.
   * The sim declares exactly the astragal void
   * volume as intended removal; the half-round
   * surface stays intended material. */
  astragal?: AstragalEdgeRecord;
  /** Present-but-hostile astragal record: the sim
   * fails the layer by this name, never guesses. */
  astragal_hostile?: string;
  /** Modeled ovolo edge (v428ovoloedge): the
   * validated measured record on an ovolo layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for a bottom edge on side B.
   * The sim declares exactly the ovolo void
   * volume as intended removal; the crown
   * surface stays intended material. */
  ovolo?: OvoloEdgeRecord;
  /** Present-but-hostile ovolo record: the sim
   * fails the layer by this name, never guesses. */
  ovolo_hostile?: string;
  /** Modeled scotia edge (v428scotiaedge): the
   * validated measured record on a scotia layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for a bottom edge on side B.
   * The sim declares exactly the scotia void
   * volume as intended removal; the scoop
   * surface stays intended material. */
  scotia?: ScotiaEdgeRecord;
  /** Present-but-hostile scotia record: the sim
   * fails the layer by this name, never guesses. */
  scotia_hostile?: string;
  /** Modeled cavetto edge (v428cavettoedge): the
   * validated measured record on a cavetto layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for a bottom edge on side B.
   * The sim declares exactly the cavetto void
   * volume as intended removal; the arc
   * surface stays intended material. */
  cavetto?: CavettoEdgeRecord;
  /** Present-but-hostile cavetto record: the sim
   * fails the layer by this name, never guesses. */
  cavetto_hostile?: string;
  /** Modeled tongue-and-groove edge
   * (v428tonguegrooveedge): the validated measured
   * record on a tonguegroove layer, span endpoints +
   * outward normal mirrored into the flipped frame
   * for a bottom edge on side B. The sim declares
   * exactly the cheek/channel void volume as
   * intended removal; tongue/lips stay intended. */
  tonguegroove?: TonguegrooveEdgeRecord;
  /** Present-but-hostile tonguegroove record: the
   * sim fails the layer by this name, never
   * guesses. */
  tonguegroove_hostile?: string;
  /** Modeled finger/box edge
   * (v428fingerjointedge): the validated measured
   * record on a fingerjoint layer, span endpoints +
   * outward normal mirrored into the flipped frame
   * for a bottom edge on side B. The sim declares
   * exactly the void/channel void volume as
   * intended removal; pins/lands stay intended. */
  fingerjoint?: FingerjointEdgeRecord;
  /** Present-but-hostile fingerjoint record: the
   * sim fails the layer by this name, never
   * guesses. */
  fingerjoint_hostile?: string;
  /** Modeled half-lap edge (v428halflapedge): the
   * validated measured record on a halflap layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for an upper (bottom) lap on
   * side B. The sim declares exactly the lap-depth
   * waste volume as intended removal; lap/shoulder
   * stay intended. */
  halflap?: HalflapEdgeRecord;
  /** Present-but-hostile halflap record: the sim
   * fails the layer by this name, never guesses. */
  halflap_hostile?: string;
  /** Modeled rabbet edge (v428rabbetedge): the
   * validated measured record on a rabbet layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for an bottom rabbet on
   * side B. The sim declares exactly the depth
   * waste volume as intended removal; step-floor/shoulder
   * stay intended. */
  rabbet?: RabbetEdgeRecord;
  /** Present-but-hostile rabbet record: the sim
   * fails the layer by this name, never guesses. */
  rabbet_hostile?: string;
  /** Modeled bridle segment (v428bridleedge): the
   * validated measured record on a bridle layer,
   * span endpoints + outward normal mirrored into
   * the flipped frame for a bottom joint on side
   * B. The sim declares exactly the cheek/channel
   * void volume as intended removal; tenon/lips/
   * shoulders stay intended. */
  bridle?: BridleEdgeRecord;
  /** Present-but-hostile bridle record: the sim
   * fails the layer by this name, never guesses. */
  bridle_hostile?: string;
};

export type LoadedJobGeometry = {
  job: Record<string, unknown>;
  job_id: string;
  dxf: string;
  layers: JobLayerGeometry[];
  bounds: {
    x_min: number; x_max: number; y_min: number; y_max: number;
    z_min: number; z_max: number;
  };
};

/** V4.15: read a finish layer's surface payload out of a raw
 * job.json layer, failing job_invalid on a present-but-malformed
 * one (the NURBS evaluator throws on deeper malformation when
 * the verifier evaluates it). Absent -> undefined (a non-finish
 * layer, or a finish layer the loader then rejects). */
function asFinishSurface(v: unknown): FinishSurface | undefined {
  if (v === undefined || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const bad = (why: string): never => fail("job_invalid", `surface payload: ${why}`);
  if (typeof o !== "object" || Array.isArray(o)) bad("not an object");
  if (o.kind !== "bspline" && o.kind !== "bezier") bad(`kind is ${JSON.stringify(o.kind)}, expected "bspline"|"bezier"`);
  const n = o.nurbs as Record<string, unknown> | undefined;
  if (typeof n !== "object" || n === null || Array.isArray(n)) {
    fail("job_invalid", "surface payload: nurbs is not an object");
  }
  if (!Array.isArray(n.poles) || !n.poles.length) bad("nurbs.poles is not a non-empty array");
  if (!Array.isArray(n.knotsU) || !Array.isArray(n.knotsV)) bad("nurbs.knotsU/knotsV are not arrays");
  if (typeof n.degreeU !== "number" || typeof n.degreeV !== "number") bad("nurbs.degreeU/degreeV are not numbers");
  if (!Array.isArray(o.uv) || o.uv.length !== 4 || !o.uv.every((x) => typeof x === "number" && Number.isFinite(x))) {
    bad("uv is not 4 finite numbers");
  }
  if (!Array.isArray(o.bbox) || o.bbox.length !== 4 || !o.bbox.every((x) => typeof x === "number" && Number.isFinite(x))) {
    bad("bbox is not 4 finite numbers");
  }
  const nm = o.normal as Record<string, unknown> | undefined;
  if (typeof nm !== "object" || nm === null || typeof nm.x !== "number" || typeof nm.y !== "number" || typeof nm.z !== "number") {
    bad("normal is not {x,y,z} numbers");
  }
  // Boundary-controlled finish (v428boundaryraster): a
  // stored boundary validates here so every geometry
  // consumer (sim-verify, sim-validate) refuses a hostile
  // one by name instead of clipping to a guess.
  try {
    validateFinishBoundary(v as FinishSurface);
  } catch (e) {
    fail("finish_boundary_invalid", e instanceof Error ? e.message : String(e));
  }
  // Constant-scallop finish (v428scallop): a stored target
  // validates here too, so every geometry consumer refuses
  // a hostile one by name instead of spacing rows to a
  // guess.
  try {
    validateFinishConstantScallop(v as FinishSurface);
  } catch (e) {
    fail("finish_constant_scallop_invalid", e instanceof Error ? e.message : String(e));
  }
  return v as FinishSurface;
}

/** Load a job's layer geometry from its job dir (job.json + root
 * DXF). Throws a NamedError (`.code`) on any failure — the CLI
 * maps it to its one-JSON-object output; library callers (the
 * V3.4 verifier) catch it the same way. */
/** Mirror one DXF loop through the flip frame (side-B
 * profile geometry for the sim's intended-floor map). */
function mirrorLoop(loop: Loop, sheet: FlipSheetPlan): Loop {
  const mp = (pt: Pt): Pt => {
    const [x, y] = mirrorPoint(sheet, pt.x, pt.y);
    return { x, y };
  };
  const segs: Seg[] = loop.segs.map((seg) => {
    if (seg.kind === "line") return { kind: "line", p1: mp(seg.p1), p2: mp(seg.p2) };
    const vertical = sheet.frame.axis === "vertical";
    const ang = (a: number) => (vertical ? Math.PI - a : -a);
    return {
      kind: "arc",
      c: mp(seg.c),
      r: seg.r,
      a0: ang(seg.a0),
      a1: ang(seg.a1),
      ccw: !seg.ccw,
    };
  });
  return { layer: loop.layer, segs, closed: loop.closed };
}

function rectLoopOf(
  layer: string,
  fp: [number, number, number, number],
): Loop {
  const [x1, y1, x2, y2] = fp;
  const pts: Pt[] = [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ];
  return {
    layer,
    segs: pts.map((pt, i) => ({
      kind: "line" as const,
      p1: pt,
      p2: pts[(i + 1) % pts.length]!,
    })),
    closed: true,
  };
}

function circleLoopOf(layer: string, cx: number, cy: number, r: number): Loop {
  return {
    layer,
    segs: [{ kind: "arc", c: { x: cx, y: cy }, r, a0: 0, a1: Math.PI * 2, ccw: true }],
    closed: true,
  };
}

export function loadJobGeometry(jobDir: string): LoadedJobGeometry {
  if (!existsSync(jobDir)) {
    fail("job_not_found", `job dir not found: ${jobDir}`);
  }
  const jobText = (() => {
    try { return readFileSync(join(jobDir, "job.json"), "utf-8"); }
    catch {
      // A dir without job.json is not a job dir at all since
      // the V4.14 cutover (no v1 fallback).
      fail("job_not_found", `no job.json in ${jobDir} — not a job dir`);
    }
  })();
  let job: Record<string, unknown>;
  try {
    job = JSON.parse(jobText) as Record<string, unknown>;
  } catch {
    fail("job_invalid", `${jobDir}/job.json is not valid JSON`);
  }
  const layers = job.layers as Record<string, unknown>[];
  if (!Array.isArray(layers)) fail("job_invalid", "job.json: layers is not an array");
  // Multi-part jobs carry a parts list; single-part jobs have
  // parts: null and a top-level z_top — same normalisation as
  // the V3.1 generator.
  const rawParts = job.parts as Record<string, unknown>[] | null | undefined;
  const parts: { name: string; z_top: number }[] = (Array.isArray(rawParts) && rawParts.length)
    ? rawParts.map((p) => ({ name: String(p.name), z_top: num(p.z_top, `parts[].z_top`) }))
    : [{ name: "__single__", z_top: num(job.z_top, "z_top (single-part job)") }];
  const partByName = new Map(parts.map((p) => [p.name, p]));
  // Side-B frame (v428sidebtoolpaths): flip datum + chosen
  // plan side tags. Absent on a one-sided job — every
  // layer below then loads exactly as before.
  const flip = (job.flip_registration ?? null) as FlipRegistration | null;
  const readySheets = new Map<number, FlipSheetPlan>(
    (flip?.sheets ?? []).filter((sh) => sh.status === "ready").map((sh) => [sh.sheet, sh]),
  );
  const planSide = new Map<string, "A" | "B">();
  // Dogbone relief plan records (v428dogbonerelief): the
  // chosen plan's per-layer record + its tool dia, for
  // validation against the census below.
  const planDogbone = new Map<string, { record: unknown; toolDia: unknown }>();
  {
    const tp = job.tool_plan as
      | { chosen?: unknown; plans?: { id?: unknown; tools?: { id?: unknown; dia_mm?: unknown }[]; layers?: { layer?: unknown; side?: unknown; tool_id?: unknown; dogbone_relief?: unknown }[] }[] }
      | undefined;
    const chosen = (tp?.plans ?? []).find((pl) => pl.id === tp?.chosen);
    const toolDiaById = new Map<string, unknown>(
      (chosen?.tools ?? []).map((t) => [String(t.id), t.dia_mm]),
    );
    for (const l of chosen?.layers ?? []) {
      if (typeof l.layer === "string" && (l.side === "A" || l.side === "B")) {
        planSide.set(l.layer, l.side);
      }
      if (typeof l.layer === "string" && l.dogbone_relief !== undefined) {
        planDogbone.set(l.layer, {
          record: l.dogbone_relief,
          toolDia: toolDiaById.get(String(l.tool_id)),
        });
      }
    }
  }
  const layoutSheetOf = (partName: string): number => {
    const layout = Array.isArray(job.layout) ? (job.layout as Record<string, unknown>[]) : [];
    const placement = layout.find((l) => l.name === partName);
    return typeof placement?.sheet === "number" ? placement.sheet : 0;
  };
  // The job's root DXF: prefer the file named after the job dir.
  const rootFiles = readdirSync(jobDir).filter((f: string) => f.toLowerCase().endsWith(".dxf"));
  const dxfName = rootFiles.find((f: string) => f === `${basename(jobDir)}.dxf`) ?? (rootFiles.length === 1 ? rootFiles[0] : undefined);
  if (!dxfName) {
    if (!rootFiles.length) fail("dxf_not_found", `no .dxf file in ${jobDir}`);
    fail("dxf_ambiguous", `multiple .dxf files in ${jobDir}: ${rootFiles.join(", ")}`);
  }
  const dxfText = decodeDxfBytes(readFileSync(join(jobDir, dxfName)));
  const ents = parseDxf(dxfText);
  const byLayer = entitiesToSegs(ents);
  // LWPOLYLINE chains via the generator's shared reader rule
  // (appendLwplSegs): a closing segment last->first only for a
  // closed-flag chain with a dangling endpoint. History: the
  // legacy DXF writer marked EVERY discretised edge closed
  // (close=True), even open chains — the 8 FACING polylines of
  // a slingshot are 8 open edge-chains that join end-to-end
  // into one outline, and an unconditional closing segment per
  // chain is a bogus chord across the outline: `assemble` then
  // builds a self-intersecting loop whose signed area cancels
  // to ~0, so the sliver filter drops the whole FACING outline
  // (0 loops), and the verify's even-odd F-fill inverts the
  // centre (V3 B19, dcb9dbc). B19 therefore made this loader
  // flag-blind — but that diverged from the generator, which
  // chords a dangling closed-flag chain: a lone
  // closed-but-unrepeated chain (the standard external DXF
  // form; census V4.26 verifyclose: 0/867 stored chains repeat
  // the first point, bench chords all on the non-job
  // GUIDE_CLAMP layer) cut closed and assembled open here,
  // where the sim fills skip open loops. The dangling rule
  // keeps B19's protection — joined chains have degree-2
  // junctions and get no chord — while a genuinely lone closed
  // chain closes, exactly as the generator cuts it. Post-B20
  // the writer marks only genuinely closed chains closed.
  // Pinned by geometry_b19.test.ts +
  // geometry_verify_close.test.ts.
  appendLwplSegs(byLayer, parseLwpl(dxfText));
  // Assemble loops per job layer only (the same assembly the
  // generator applies, so the planes show the same outlines the
  // toolpaths were cut from). Guide layers are never cut and
  // their overlapping outlines can hang assembly
  // (v428kookabuschecka).
  const loopsByLayer = new Map<string, Loop[]>();
  const jobLayerNames = new Set(layers.map((l) => String(l.layer)));
  for (const [name, segs] of byLayer) {
    if (!jobLayerNames.has(name)) continue;
    loopsByLayer.set(name, assemble(segs));
  }
  const outLayers: JobLayerGeometry[] = [];
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity;
  let zMin = Infinity, zMax = -Infinity;
  // The stock top, for facing layers only (B16): computed once
  // when the job has a facing layer; a job without one never
  // needs it, so an undeterminable stock top fails only there.
  const facingStockTop: number | null = layers.some((jl) => jl.operation === "facing") ? stockTopMm(job) : null;
  for (const jl of layers) {
    const name = String(jl.layer);
    const part = (jl.part ? partByName.get(String(jl.part)) : parts[0]) ?? parts[0];
    if (jl.part && !partByName.has(String(jl.part))) {
      fail("part_missing", `layer ${name} names part ${jl.part}, not in job.json parts`);
    }
    const startDepth = num(jl.start_depth, `${name}.start_depth`);
    const cutDepth = num(jl.cut_depth, `${name}.cut_depth`);
    // Side-B synthetic / registration layers cut from the
    // flipped stock top (sheet thickness); the deferred
    // profile keeps its part-top Z band, mirrored in XY.
    const sheetPlan = readySheets.get(layoutSheetOf(String(jl.part ?? ""))) ?? null;
    const isBottom = jl.side === "bottom";
    const isRegistration = name.startsWith("FLIP_REGISTRATION");
    const side = planSide.get(name);
    const thickness = sheetPlan?.thickness_mm ?? stockTopMm(job) ?? part.z_top;
    // A facing layer cuts from the stock top down to the part top
    // (B16) — its cut top is stockTop, not the part top. Every
    // other layer cuts from the part top down.
    // Deferred profile on side B: flipped-frame band
    // [thickness-part_top, thickness] (the generator's
    // mirrorMoves Z shift) — a short part's profile never
    // flies at side-A Z in the flipped setup.
    const isBProfile = side === "B" && jl.operation === "profile" && !isBottom && !isRegistration;
    // Bottom chamfer on side B (v428chamfersideb): the
    // former bottom face is the flipped stock top, so the
    // chamfer band is [thickness-height-margin, thickness]
    // and its DXF contour mirrors like the profile's.
    const isBChamfer = side === "B" && jl.operation === "chamfer" && !isBottom && !isRegistration;
    // Bottom roundover on side B (v428bottomedgesideb):
    // same flipped band form, [thickness-R-rb, thickness].
    const isBRoundover = side === "B" && jl.operation === "roundover" && !isBottom && !isRegistration;
    // Bottom countersink on side B
    // (v428bottomcountersink): same flipped band form,
    // [thickness-apex, thickness], opening circle
    // mirrored like the profile's.
    const isBCountersink = side === "B" && jl.operation === "countersink" && !isBottom && !isRegistration;
    // Bottom thread on side B (v428bottomthreadmilling):
    // same flipped band form, [thickness-start-depth,
    // thickness-start], major circle mirrored.
    const isBThread = side === "B" && jl.operation === "thread_milling" && !isBottom && !isRegistration;
    // Bottom engraving on side B (v428bottomengraving):
    // same flipped band form, [thickness-depth,
    // thickness], centreline contour mirrored.
    const isBEngraving = side === "B" && jl.operation === "engraving" && !isBottom && !isRegistration;
    // Bottom keyhole on side B (v428keyholeslot): same
    // flipped band form, [thickness-floor, thickness],
    // undercut capsule mirrored like the profile's.
    const isBKeyhole = side === "B" && (jl.operation === "keyhole" || jl.operation === "tslot" || jl.operation === "dovetail" || jl.operation === "fluting" || jl.operation === "ogee" || jl.operation === "cove" || jl.operation === "bead" || jl.operation === "thumbnail" || jl.operation === "astragal" || jl.operation === "ovolo" || jl.operation === "scotia" || jl.operation === "cavetto" || jl.operation === "tonguegroove" || jl.operation === "fingerjoint" || jl.operation === "halflap" || jl.operation === "rabbet" || jl.operation === "dado" || jl.operation === "mortise" || jl.operation === "tenon" || jl.operation === "biscuit" || jl.operation === "pocketscrew" || jl.operation === "hingecup" || jl.operation === "camlock" || jl.operation === "shelfpin" || jl.operation === "ventslot" || jl.operation === "orringgroove" || jl.operation === "kerfbend" || jl.operation === "penciltrace" || jl.operation === "waterline" || jl.operation === "flowline" || jl.operation === "foldvgroove" || jl.operation === "bridle") && !isBottom && !isRegistration;
    const zTop = jl.operation === "facing"
      ? r3(facingStockTop ?? fail("job_invalid", "job has no part z_top (or top-level z_top) — cannot determine the stock top"))
      : isBottom || isRegistration || isBProfile || isBChamfer || isBRoundover || isBCountersink || isBThread || isBEngraving || isBKeyhole
        ? r3(thickness - (jl.operation === "drill" ? 0 : startDepth))
        : r3(part.z_top - startDepth);
    const floorZ = isBottom || isRegistration || isBProfile || isBChamfer || isBRoundover || isBCountersink || isBThread || isBEngraving || isBKeyhole
      ? r3(thickness - startDepth - cutDepth)
      : typeof jl.floor_z === "number" && Number.isFinite(jl.floor_z)
        ? r3(jl.floor_z as number)
        : r3(zTop - cutDepth);
    let loops = loopsByLayer.get(name);
    if ((isBottom || isRegistration) && sheetPlan) {
      // Synthetic geometry from the layer record, mirrored
      // into the setup frame (no DXF entities by design).
      if (isRegistration) {
        loops = sheetPlan.registration_holes.map((h) =>
          circleLoopOf(name, h.x_mm, h.y_mm, h.diameter_mm / 2),
        );
      } else if (jl.operation === "pocket" && Array.isArray(jl.footprint_mm)) {
        // Non-rectangular floor (F2e): the mirrored census
        // outline loops, not the footprint rectangle.
        loops = jl.outline_mm !== undefined
          ? bottomOutlineLoops(
              name,
              mirrorBottomOutline(sheetPlan, jl.outline_mm as BottomOutline),
            ) as Loop[]
          : [
              rectLoopOf(
                name,
                mirrorFootprint(sheetPlan, jl.footprint_mm as [number, number, number, number]),
              ),
            ];
      } else if ((jl.operation === "drill" || jl.operation === "spotdrill" || jl.operation === "reamerfinish" || jl.operation === "rigidtapping") && Array.isArray(jl.centres)) {
        const dia = typeof jl.diameter === "number" ? jl.diameter : 0;
        loops = (jl.centres as [number, number][]).map(([cx, cy]) => {
          const [mx, my] = mirrorPoint(sheetPlan, cx, cy);
          return circleLoopOf(name, mx, my, dia / 2);
        });
      }
    } else if (side === "B" && sheetPlan && loops) {
      loops = loops.map((loop) => mirrorLoop(loop, sheetPlan));
    }
    // V4.15: a finish layer has no DXF entities by design — its
    // geometry is the surface payload on the job layer. Anything
    // else without entities is still an error, and a finish layer
    // without a surface payload is a broken job, not an empty
    // plane (the payload is validated below).
    const surface = asFinishSurface(jl.surface);
    if (!loops && !isBottom && !isRegistration && !(jl.operation === "finish" && surface !== undefined)) {
      fail("layer_missing_in_dxf", `job layer ${name} has no entities in ${dxfName}`);
    }
    if (jl.operation === "finish" && surface === undefined) {
      fail("job_invalid", `job layer ${name} is a finish layer with no surface payload in job.json`);
    }
    const cutLoops = loops ?? [];
    // Floor-fillet radius from the layer estimate (the
    // classifier's detected floor-wall fillet, V4.17 slice 1).
    // Plausibility (v426floorfilletguard): finite, >0, no wider
    // than the layer's own depth span (the fillet's wall tangent
    // sits rc above the floor — past the span the intended
    // solid rises above the part top and excuses uncut stock
    // as fillet material) and <= 1000 (the estimator depth
    // cap, bounding a hostile floor_z that widens the span).
    // Anything else is no fillet (the absent-field sharp floor).
    const est = (jl.est ?? null) as {
      floor_fillet_radius_mm?: unknown;
      inlay_pair?: { role?: unknown };
      chamfer_edge?: { width_mm?: unknown; height_mm?: unknown; tip_margin_mm?: unknown; edge?: unknown; ring?: unknown; partial?: unknown; centre_mm?: unknown; contour_radius_mm?: unknown; wall_radius_mm?: unknown; included_angle_deg?: unknown };
      countersink?: {
        hole_dia_mm?: unknown; top_dia_mm?: unknown; depth_mm?: unknown;
        included_angle_deg?: unknown; apex_depth_mm?: unknown;
        edge?: unknown; opening_z_mm?: unknown;
      };
      thread_milling?: unknown;
      keyhole?: unknown;
      tslot?: unknown;
      dovetail?: unknown;
      fluting?: unknown;
      dado?: unknown;
      mortise?: unknown;
      tenon?: unknown;
      biscuit?: unknown;
      pocketscrew?: unknown;
      hingecup?: unknown;
      camlock?: unknown;
      shelfpin?: unknown;
      foldvgroove?: unknown;
      ventslot?: unknown;
      orringgroove?: unknown;
      kerfbend?: unknown;
      commonline?: unknown;
      penciltrace?: unknown;
      waterline?: unknown;
      flowline?: unknown;
      peckdrill?: unknown;
      spotdrill?: unknown;
      reamerfinish?: unknown;
      rigidtapping?: unknown;
      helicalbore?: unknown;
      trochoidalslot?: unknown;
      rampentry?: unknown;
      plungeroughing?: unknown;
      spiralfinish?: unknown;
      flatlandfinish?: unknown;
      leadinout?: unknown;
      onionskin?: unknown;
      ogee?: unknown;
      cove?: unknown;
      bead?: unknown;
      thumbnail?: unknown;
      astragal?: unknown;
      ovolo?: unknown;
      scotia?: unknown;
      cavetto?: unknown;
      tonguegroove?: unknown;
      fingerjoint?: unknown;
      halflap?: unknown;
      rabbet?: unknown;
      bridle?: unknown;
      roundover?: {
        radius_mm?: unknown; ball_dia_mm?: unknown;
        scallop_mm?: unknown; passes?: unknown; edge?: unknown;
        depth_mm?: unknown; clearance_mm?: unknown; through?: unknown;
        route?: unknown;
        radius_bit?: { radius_mm?: unknown; dia_mm?: unknown };
        radius_tolerance_mm?: unknown; partial?: unknown;
      };
    } | null;
    // Chamfer record plausibility (v428chamferdetect):
    // finite positive width/height bounded by the layer's
    // own z span (+ margin), margin bounded — anything
    // else is no record (sim fails by name).
    const chRaw = est?.chamfer_edge;
    const chCentre = Array.isArray(chRaw?.centre_mm) && chRaw.centre_mm.length === 2 &&
        chRaw.centre_mm.every((v) => typeof v === "number" && Number.isFinite(v))
      ? (chRaw.centre_mm as [number, number])
      : undefined;
    const chPartial = chRaw?.partial !== undefined &&
        typeof chRaw.width_mm === "number" && typeof chRaw.height_mm === "number" &&
        typeof chRaw.tip_margin_mm === "number" &&
        typeof chRaw.included_angle_deg === "number" &&
        Number.isFinite(chRaw.included_angle_deg) &&
        chRaw.included_angle_deg > 0 && chRaw.included_angle_deg < 180
      ? validatePartialSpan(chRaw.partial, {
          widthMm: chRaw.width_mm, heightMm: chRaw.height_mm,
          tipMarginMm: chRaw.tip_margin_mm, angleDeg: chRaw.included_angle_deg,
          ...(chCentre ? { centreMm: chCentre } : {}),
          ...(typeof chRaw.contour_radius_mm === "number"
            ? { contourRadiusMm: chRaw.contour_radius_mm }
            : {}),
          ...(typeof chRaw.wall_radius_mm === "number"
            ? { wallRadiusMm: chRaw.wall_radius_mm }
            : {}),
          ...(chRaw.ring === "outer" || chRaw.ring === "pocket"
            ? { ring: chRaw.ring as "outer" | "pocket" }
            : {}),
        })
      : null;
    let chamferRec =
      jl.operation === "chamfer" &&
      typeof chRaw?.width_mm === "number" && Number.isFinite(chRaw.width_mm) &&
      chRaw.width_mm > 0 && chRaw.width_mm <= 1000 &&
      typeof chRaw?.height_mm === "number" && Number.isFinite(chRaw.height_mm) &&
      chRaw.height_mm > 0 && chRaw.height_mm <= 1000 &&
      typeof chRaw?.tip_margin_mm === "number" && Number.isFinite(chRaw.tip_margin_mm) &&
      chRaw.tip_margin_mm >= 0 && chRaw.tip_margin_mm <= 100 &&
      chRaw.height_mm <= zTop - floorZ + 0.01 &&
      (chRaw.partial === undefined ||
        (chPartial !== null && "span" in chPartial &&
          (chPartial.span.kind !== "arc" ||
            chRaw.ring === "outer" || chRaw.ring === "pocket")))
        ? {
            width_mm: chRaw.width_mm,
            height_mm: chRaw.height_mm,
            tip_margin_mm: chRaw.tip_margin_mm,
            ...(chRaw.edge === "bottom" || chRaw.edge === "top"
              ? { edge: chRaw.edge as "bottom" | "top" }
              : {}),
            ...(chRaw.ring === "outer" || chRaw.ring === "pocket"
              ? { ring: chRaw.ring as "outer" | "pocket" }
              : {}),
            ...(chPartial !== null && "span" in chPartial
              ? {
                  partial: chPartial.span,
                  ...(chCentre ? { centre_mm: chCentre } : {}),
                  ...(typeof chRaw.contour_radius_mm === "number"
                    ? { contour_radius_mm: chRaw.contour_radius_mm }
                    : {}),
                  ...(typeof chRaw.wall_radius_mm === "number"
                    ? { wall_radius_mm: chRaw.wall_radius_mm }
                    : {}),
                  included_angle_deg: chRaw.included_angle_deg as number,
                }
              : {}),
          }
        : undefined;
    // Bottom partial span on side B
    // (v428bottompartialchamfer): the loops above were
    // mirrored into the flipped frame, so the span
    // record + ring centre mirror with them — the sim
    // design/groove surfaces and probes then key on the
    // same frame the moves cut in. Validation above ran
    // on the stored (side-A) record; a wrongly-mirrored
    // stored span stays wrong after this mirror and
    // fails the sim probes/gouge checks by name.
    if (chamferRec?.partial && side === "B" && sheetPlan) {
      chamferRec = {
        ...chamferRec,
        partial: mirrorPartialChamferSpan(
          chamferRec.partial,
          sheetPlan.frame.axis === "vertical",
          (x, y) => mirrorPoint(sheetPlan, x, y),
        ),
        ...(chamferRec.centre_mm
          ? {
              centre_mm: mirrorPoint(
                sheetPlan, chamferRec.centre_mm[0], chamferRec.centre_mm[1],
              ),
            }
          : {}),
      };
    }
    // Span-on-contour (v428bottompartialchamfer hostile
    // leg): an over-extended / wrongly-mirrored span
    // record leaves the layer contour into the sharp
    // remainder, where its feathered groove surface
    // would excuse the uncut design band as residual.
    // Drop the record — the sim fails
    // chamfer_record_missing by name, mirroring the
    // generator's chamfer_partial_span_mismatch refusal.
    if (chamferRec?.partial) {
      const contour = cutLoops.find((l) => l.closed);
      if (contour && partialSpanContourError(chamferRec.partial, {
        widthMm: chamferRec.width_mm,
        heightMm: chamferRec.height_mm,
        tipMarginMm: chamferRec.tip_margin_mm,
        angleDeg: chamferRec.included_angle_deg ?? 90,
        ...(chamferRec.centre_mm ? { centreMm: chamferRec.centre_mm } : {}),
        ...(chamferRec.contour_radius_mm !== undefined
          ? { contourRadiusMm: chamferRec.contour_radius_mm }
          : {}),
        ...(chamferRec.wall_radius_mm !== undefined
          ? { wallRadiusMm: chamferRec.wall_radius_mm }
          : {}),
      }, contour)) {
        chamferRec = undefined;
      }
    }
    // Countersink record plausibility
    // (v428countersinkfly): finite positive hole<top,
    // depth bounded by the layer z span, apex at/below
    // the cone bottom — anything else is no record
    // (sim fails by name).
    const csRaw = est?.countersink;
    const countersinkRec =
      jl.operation === "countersink" &&
      typeof csRaw?.hole_dia_mm === "number" && Number.isFinite(csRaw.hole_dia_mm) &&
      csRaw.hole_dia_mm > 0 && csRaw.hole_dia_mm <= 1000 &&
      typeof csRaw?.top_dia_mm === "number" && Number.isFinite(csRaw.top_dia_mm) &&
      csRaw.top_dia_mm > csRaw.hole_dia_mm && csRaw.top_dia_mm <= 1000 &&
      typeof csRaw?.depth_mm === "number" && Number.isFinite(csRaw.depth_mm) &&
      csRaw.depth_mm > 0 && csRaw.depth_mm <= 1000 &&
      typeof csRaw?.included_angle_deg === "number" && Number.isFinite(csRaw.included_angle_deg) &&
      csRaw.included_angle_deg > 0 && csRaw.included_angle_deg < 180 &&
      typeof csRaw?.apex_depth_mm === "number" && Number.isFinite(csRaw.apex_depth_mm) &&
      csRaw.apex_depth_mm >= csRaw.depth_mm && csRaw.apex_depth_mm <= 1000 &&
      csRaw.depth_mm <= zTop - floorZ + 0.01 &&
      // Consistency (v428bottomcountersink): apex/depth
      // are the measured cone at the recorded angle — a
      // hostile over-deep/wrong-angle record is no record
      // (sim fails countersink_record_missing by name).
      Math.abs(
        csRaw.apex_depth_mm -
          csRaw.top_dia_mm / 2 /
            Math.tan((csRaw.included_angle_deg / 2) * (Math.PI / 180)),
      ) <= 0.05 &&
      Math.abs(
        csRaw.depth_mm -
          (csRaw.top_dia_mm - csRaw.hole_dia_mm) / 2 /
            Math.tan((csRaw.included_angle_deg / 2) * (Math.PI / 180)),
      ) <= 0.05 &&
      (csRaw.edge === undefined || csRaw.edge === "bottom" ||
        csRaw.edge === "pocket_floor" ||
        csRaw.edge === "bottom_pocket_floor")
        ? {
            hole_dia_mm: csRaw.hole_dia_mm,
            top_dia_mm: csRaw.top_dia_mm,
            depth_mm: csRaw.depth_mm,
            included_angle_deg: csRaw.included_angle_deg,
            apex_depth_mm: csRaw.apex_depth_mm,
            ...(csRaw.edge === "bottom" || csRaw.edge === "pocket_floor" ||
                csRaw.edge === "bottom_pocket_floor"
              ? { edge: csRaw.edge as "bottom" | "pocket_floor" | "bottom_pocket_floor" }
              : {}),
            ...(typeof csRaw.opening_z_mm === "number" &&
            Number.isFinite(csRaw.opening_z_mm)
              ? { opening_z_mm: csRaw.opening_z_mm }
              : {}),
          }
        : undefined;
    // Roundover record plausibility
    // (v428roundoverfly, v428radiusbitroute,
    // v428pocketholeroundover): radius bounded by layer
    // z span (z_top to wall tangent = R); ball route
    // needs the recorded ball, scallop range and priced
    // pass count; radius-bit route (outer/bottom only)
    // needs the recorded bit (dia > 2*radius), passes 1,
    // and a bit radius matching measured R within the
    // recorded tolerance; internal pocket-top/hole
    // edges are ball-only and must also carry measured
    // depth past the wall tangent with the groove
    // clearing the floor (unless thru) and clearance
    // wider than the ball. Anything else is no record
    // (sim fails by name, verifier never weakened).
    const roRaw = est?.roundover;
    const roInternal = roRaw?.edge === "pocket_top" || roRaw?.edge === "hole" ||
      roRaw?.edge === "bottom_pocket_top" || roRaw?.edge === "bottom_hole";
    const roBottomInternal = roRaw?.edge === "bottom_pocket_top" ||
      roRaw?.edge === "bottom_hole";
    // Pocket floor / island-top (v428pocketfloorfillet):
    // ball-only internal rings with measured depth/
    // clearance; the floor ring is concave (ball must
    // fit R, clearance run >= R+rb, passes priced by
    // the concave rule), the island-top ring convex
    // (groove clears floor + pocket wall, convex
    // pricing). A wrong-R / mispriced record drops —
    // the sim fails roundover_record_missing by name.
    const roFloor = roRaw?.edge === "pocket_floor";
    const roBase = roRaw?.edge === "island_base";
    const roConcave = roFloor || roBase;
    const roIsland = roRaw?.edge === "island_top";
    const roRadiusOk =
      jl.operation === "roundover" &&
      typeof roRaw?.radius_mm === "number" && Number.isFinite(roRaw.radius_mm) &&
      roRaw.radius_mm > 0 && roRaw.radius_mm <= 1000 &&
      roRaw.radius_mm <= zTop - floorZ + 0.01;
    const roBallOk =
      (roRaw?.route === undefined || roRaw?.route === "ball-nose") &&
      typeof roRaw?.ball_dia_mm === "number" && Number.isFinite(roRaw.ball_dia_mm) &&
      roRaw.ball_dia_mm > 0 && roRaw.ball_dia_mm <= 1000 &&
      typeof roRaw?.scallop_mm === "number" && Number.isFinite(roRaw.scallop_mm) &&
      roRaw.scallop_mm >= 0.001 && roRaw.scallop_mm <= 0.5 &&
      typeof roRaw?.passes === "number" && Number.isInteger(roRaw.passes) &&
      roRaw.passes >= (roConcave ? 1 : 2) && roRaw.passes <= 721;
    const roBit = roRaw?.radius_bit;
    const roBitOk =
      (!roInternal || roBottomInternal) && !roConcave && !roIsland &&
      roRaw?.route === "radius-bit" &&
      typeof roBit?.radius_mm === "number" && Number.isFinite(roBit.radius_mm) &&
      roBit.radius_mm > 0 && roBit.radius_mm <= 1000 &&
      typeof roBit?.dia_mm === "number" && Number.isFinite(roBit.dia_mm) &&
      roBit.dia_mm > 2 * roBit.radius_mm && roBit.dia_mm <= 1000 &&
      typeof roRaw?.radius_tolerance_mm === "number" &&
      Number.isFinite(roRaw.radius_tolerance_mm) &&
      roRaw.radius_tolerance_mm >= 0 && roRaw.radius_tolerance_mm <= 5 &&
      typeof roRaw?.radius_mm === "number" &&
      Math.abs(roBit.radius_mm - roRaw.radius_mm) <=
        roRaw.radius_tolerance_mm + 1e-9 &&
      roRaw?.passes === 1;
    const roEdgeOk =
      roRaw?.edge === undefined || roRaw.edge === "top" ||
      roRaw.edge === "bottom" || roInternal || roConcave || roIsland;
    const roBitPlace = roBitOk && typeof roRaw?.radius_mm === "number"
      ? roundoverRadiusBitPlacement(
          roRaw.radius_mm, roBit!.radius_mm as number, roBit!.dia_mm as number)
      : null;
    const roPriced = roConcave || roIsland
      ? (typeof roRaw?.radius_mm === "number" &&
         typeof roRaw?.ball_dia_mm === "number" &&
         typeof roRaw?.scallop_mm === "number"
          ? (roConcave ? pocketFloorPassCount : roundoverPassCount)(
              roRaw.radius_mm, roRaw.ball_dia_mm, roRaw.scallop_mm)
          : null)
      : null;
    const roFloorIslandOk = !(roConcave || roIsland) || (
      typeof roRaw?.depth_mm === "number" && Number.isFinite(roRaw.depth_mm) &&
      typeof roRaw?.radius_mm === "number" &&
      roRaw.depth_mm > roRaw.radius_mm && roRaw.depth_mm <= 1000 &&
      typeof roRaw?.clearance_mm === "number" && Number.isFinite(roRaw.clearance_mm) &&
      roRaw.clearance_mm > 0 && roRaw.clearance_mm <= 1000 &&
      typeof roRaw?.ball_dia_mm === "number" &&
      (roConcave
        ? roRaw.ball_dia_mm <= 2 * roRaw.radius_mm + 1e-9 &&
          roRaw.clearance_mm >= roRaw.radius_mm + roRaw.ball_dia_mm / 2 - 1e-9
        : roRaw.depth_mm >= roRaw.radius_mm + roRaw.ball_dia_mm / 2 - 1e-9 &&
          roRaw.clearance_mm > roRaw.ball_dia_mm) &&
      roPriced !== null && roPriced.passes === roRaw.passes
    );
    const roInternalOk = !roInternal || (
      typeof roRaw?.depth_mm === "number" && Number.isFinite(roRaw.depth_mm) &&
      typeof roRaw?.radius_mm === "number" &&
      roRaw.depth_mm > roRaw.radius_mm && roRaw.depth_mm <= 1000 &&
      typeof roRaw?.clearance_mm === "number" && Number.isFinite(roRaw.clearance_mm) &&
      roRaw.clearance_mm <= 1000 &&
      (roBitOk
        ? roBitPlace !== null &&
          roRaw.clearance_mm >=
            (roBit!.dia_mm as number) + roBitPlace.shiftMm - roRaw.radius_mm - 1e-9 &&
          (roRaw.through === true ||
            (roRaw.through === undefined &&
              roRaw.depth_mm >= roBitPlace.tipDepthMm - 1e-9))
        : typeof roRaw?.ball_dia_mm === "number" &&
          roRaw.clearance_mm > roRaw.ball_dia_mm &&
          (roRaw.through === true ||
            (roRaw.through === undefined &&
              roRaw.depth_mm >= roRaw.radius_mm + roRaw.ball_dia_mm / 2 - 1e-9)))
    );
    // Partial span (v428partialinternalroundover top
    // pocket-top/hole, v428bottompartialinternal bottom
    // pocket-top/hole, v428partialfloorisland pocket-
    // floor/island-top/island-base): ball-only, span
    // structurally valid against R/ball and lying on
    // the layer contour loop — an over-extended/
    // wrong-R/wrongly-mirrored span drops the whole
    // record (sim fails by name). A bottom span on
    // side B mirrors with the loops into the flipped
    // frame; a wrongly-mirrored stored span stays
    // wrong after this mirror and fails the contour
    // check by name.
    const roPartialChecked = roRaw?.partial !== undefined &&
        typeof roRaw?.radius_mm === "number" &&
        typeof roRaw?.ball_dia_mm === "number"
      ? validatePartialRoundoverSpan(roRaw.partial, {
          radiusMm: roRaw.radius_mm, ballDiaMm: roRaw.ball_dia_mm,
        })
      : null;
    const roPartialStored = roPartialChecked && "span" in roPartialChecked
      ? roPartialChecked.span
      : undefined;
    const roPartial = roPartialStored && side === "B" && sheetPlan
      ? mirrorPartialRoundoverSpan(
          roPartialStored,
          sheetPlan.frame.axis === "vertical",
          (x, y) => mirrorPoint(sheetPlan, x, y),
        )
      : roPartialStored;
    const roPartialOk = roRaw?.partial === undefined || (
      (roRaw.edge === "pocket_top" || roRaw.edge === "hole" ||
        roConcave || roIsland ||
        roRaw.edge === "bottom_pocket_top" || roRaw.edge === "bottom_hole") &&
      roBallOk && !roBitOk && roPartial !== undefined &&
      cutLoops.length === 1 && cutLoops[0]!.closed &&
      partialRoundoverContourError(roPartial, cutLoops[0]!) === null
    );
    const roundoverRec = roRadiusOk && roEdgeOk && roInternalOk && roFloorIslandOk && roPartialOk && (roBallOk || roBitOk)
      ? {
          radius_mm: roRaw!.radius_mm as number,
          ...(roBitOk
            ? {
                route: "radius-bit" as const,
                radius_bit: {
                  radius_mm: roBit!.radius_mm as number,
                  dia_mm: roBit!.dia_mm as number,
                },
                radius_tolerance_mm: roRaw!.radius_tolerance_mm as number,
                scallop_mm: 0,
                passes: 1,
              }
            : {
                ball_dia_mm: roRaw!.ball_dia_mm as number,
                scallop_mm: roRaw!.scallop_mm as number,
                passes: roRaw!.passes as number,
              }),
          ...(roRaw!.edge === "bottom" || roRaw!.edge === "top" || roInternal || roConcave || roIsland
            ? { edge: roRaw!.edge as "bottom" | "top" | "pocket_top" | "hole" | "bottom_pocket_top" | "bottom_hole" | "pocket_floor" | "island_top" | "island_base" }
            : {}),
          ...(roInternal || roConcave || roIsland
            ? {
                depth_mm: roRaw!.depth_mm as number,
                clearance_mm: roRaw!.clearance_mm as number,
                ...(roRaw!.through === true ? { through: true } : {}),
              }
            : {}),
          ...(roPartial ? { partial: roPartial } : {}),
        }
      : undefined;
    // Thread milling record plausibility
    // (v428threadmilling): the shared record validation
    // (spec/hole/tool/depth consistency — a hostile
    // over-deep/over-wide/pitch-mismatched record is no
    // record, sim fails by name) plus the layer's own
    // start/cut depths matching the record.
    const tmChecked = jl.operation === "thread_milling"
      ? validateThreadMillingRecord(est?.thread_milling)
      : null;
    // Edge/setup pairing: a bottom record planned side A
    // (or a top record planned side B) is no record —
    // the sim fails the layer by name instead of
    // declaring a groove in the wrong setup/frame.
    const threadRec = tmChecked && "record" in tmChecked &&
        Math.abs(startDepth - (threadOpeningOffsetMm(tmChecked.record) +
          tmChecked.record.start_depth_mm)) <= 0.01 &&
        Math.abs(cutDepth - tmChecked.record.thread_depth_mm) <= 0.01 &&
        (tmChecked.record.edge === "bottom" ||
          tmChecked.record.edge === "bottom_pocket_floor") === (side === "B")
      ? tmChecked.record
      : undefined;
    const pairJob = job.inlay_pair_job as { role?: unknown } | undefined;
    const inlayPlug =
      pairJob?.role === "plug" && est?.inlay_pair?.role === "male";
    const inlayRole = inlayPlug
      ? undefined
      : est?.inlay_pair?.role === "female" || est?.inlay_pair?.role === "male"
        ? est.inlay_pair.role
        : undefined;
    const rcRaw = est?.floor_fillet_radius_mm;
    const rc = typeof rcRaw === "number" && Number.isFinite(rcRaw) && rcRaw > 0
      && rcRaw <= zTop - floorZ && rcRaw <= 1000
      ? rcRaw
      : null;
    for (const loop of cutLoops) {
      for (const p of loopPoints(loop)) {
        if (p.x < xMin) xMin = p.x;
        if (p.x > xMax) xMax = p.x;
        if (p.y < yMin) yMin = p.y;
        if (p.y > yMax) yMax = p.y;
      }
    }
    // A finish layer's footprint is its surface bbox — it may
    // extend past every loop (a sculpted top crowns the part,
    // its bbox IS the part footprint, covered by the profile
    // loop — but a pocket-floor surface's bbox is not).
    if (surface !== undefined) {
      const [sx0, sy0, sx1, sy1] = surface.bbox;
      if (sx0 < xMin) xMin = sx0;
      if (sx1 > xMax) xMax = sx1;
      if (sy0 < yMin) yMin = sy0;
      if (sy1 > yMax) yMax = sy1;
    }
    if (zTop > zMax) zMax = zTop;
    if (floorZ < zMin) zMin = floorZ;
    // Dogbone relief validation (v428dogbonerelief): a
    // planned record validates against the census + plan
    // tool dia + host contour (side-A frame; a deferred
    // profile record then mirrors like its loops). A
    // hostile record stands as dogbone_hostile so the
    // sim fails by name and declares no disc.
    let dogboneRec: JobLayerGeometry["dogbone"];
    let dogboneHostile: string | undefined;
    const plannedDogbone = planDogbone.get(name);
    if (plannedDogbone) {
      const census = validateDogboneCensus(
        (jl.est as { dogbone?: unknown } | undefined)?.dogbone);
      const toolDia = typeof plannedDogbone.toolDia === "number"
        ? plannedDogbone.toolDia : NaN;
      const checked = validateDogboneRelief(
        plannedDogbone.record, census, toolDia);
      if ("error" in checked) {
        dogboneHostile = checked.error;
      } else if (checked.record.corners.some((c) => {
        const cc = census!.corners.find((k) =>
          Math.hypot(k.corner_mm[0] - c.corner_mm[0],
            k.corner_mm[1] - c.corner_mm[1]) <= 0.02)!;
        // Contour check in the side-A frame: unmirror is
        // its own inverse, so check against loops before
        // mirroring when side B.
        const sideALoops = side === "B" && sheetPlan
          ? cutLoops.map((loop) => mirrorLoop(loop, sheetPlan))
          : cutLoops;
        return !dogboneCornerOnLoops(cc, sideALoops);
      })) {
        dogboneHostile =
          "dogbone relief corner is not on the host contour with its measured walls";
      } else {
        let record = checked.record;
        if (side === "B" && sheetPlan) {
          const vertical = sheetPlan.frame.axis === "vertical";
          const mp = (pt: [number, number]): [number, number] =>
            mirrorPoint(sheetPlan, pt[0], pt[1]);
          const md = (d: [number, number]): [number, number] =>
            vertical ? [-d[0], d[1]] : [d[0], -d[1]];
          record = {
            ...record,
            corners: record.corners.map((c) => ({
              ...c,
              corner_mm: mp(c.corner_mm),
              centre_mm: mp(c.centre_mm),
              wall_dirs_mm: [md(c.wall_dirs_mm[0]), md(c.wall_dirs_mm[1])],
            })),
            refused: record.refused.map((r) => ({
              ...r, corner_mm: mp(r.corner_mm),
            })),
          };
        }
        dogboneRec = { record, census: census! };
      }
    }
    // Engraving validation (v428engraving top,
    // v428bottomengraving bottom): the groove record
    // validates against the centreline contour in the
    // stored side-A frame; a hostile/missing record
    // stands as engraving_hostile so the sim fails by
    // name and declares no groove. Face/setup pairing:
    // a bottom record planned side A (or a top record
    // planned side B) is hostile, never declared in
    // the wrong setup. A bottom record on side B
    // mirrors with its loops into the flipped frame —
    // a wrongly-mirrored stored stroke stays wrong
    // after this mirror and fails the contour check.
    let engravingRec: EngravingRecord | undefined;
    let engravingHostile: string | undefined;
    if (jl.operation === "engraving") {
      const sideALoops = side === "B" && sheetPlan
        ? cutLoops.map((loop) => mirrorLoop(loop, sheetPlan))
        : cutLoops;
      const checked = validateEngravingRecord(
        (jl.est as { engraving?: unknown } | undefined)?.engraving,
        sideALoops,
      );
      if ("error" in checked) {
        engravingHostile = checked.error;
      } else if ((checked.record.face === "bottom") !== (side === "B")) {
        engravingHostile =
          `engraving_record_missing: engraving layer face is ${checked.record.face} ` +
          `but it is dispositioned side ${side ?? "A"} — a bottom groove flies ` +
          "only in the side-B flip setup and a top groove only from side A; " +
          "refusing to declare a groove in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        engravingHostile =
          "engraving_record_missing: bottom engraving layer has no ready flip " +
          "datum for its sheet — the mirrored side-B frame cannot register";
      } else if (side === "B" && sheetPlan) {
        engravingRec = mirrorEngravingRecord(
          checked.record,
          sheetPlan.frame.axis === "vertical",
          (x, y) => mirrorPoint(sheetPlan, x, y),
        );
      } else {
        engravingRec = checked.record;
      }
    }
    // Keyhole validation (v428keyholeslot): the shared
    // record validation plus layer start/cut depths
    // matching the floor depth; a hostile/missing
    // record stands as keyhole_hostile so the sim fails
    // by name and declares no undercut. Edge/setup
    // pairing: a bottom record planned side A (or a top
    // record planned side B) is hostile. A bottom
    // record on side B mirrors its entry/end centres
    // with its loops into the flipped frame.
    let keyholeRec: KeyholeSlotRecord | undefined;
    let keyholeHostile: string | undefined;
    if (jl.operation === "keyhole") {
      const checked = validateKeyholeSlotRecord(est?.keyhole);
      if ("error" in checked) {
        keyholeHostile = `keyhole_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth -
            (checked.record.pocket_depth_mm ?? 0)) > 0.01 ||
          Math.abs(cutDepth - checked.record.floor_depth_mm) > 0.01) {
        keyholeHostile =
          `keyhole_record_missing: keyhole layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `pocket depth ${checked.record.pocket_depth_mm ?? 0} mm + ` +
          `floor depth ${checked.record.floor_depth_mm} mm from the ` +
          "opening face/pocket floor — refusing to declare a " +
          "guessed undercut";
      } else if (((checked.record.edge === "bottom" ||
            checked.record.edge === "bottom_pocket_floor")) !==
          (side === "B")) {
        keyholeHostile =
          `keyhole_record_missing: keyhole layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom keyhole flies only in the side-B ` +
          "flip setup and a top keyhole only from side A; refusing to " +
          "declare an undercut in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        keyholeHostile =
          "keyhole_record_missing: bottom keyhole layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        keyholeRec = {
          ...checked.record,
          entry_centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.entry_centre_mm[0],
            checked.record.entry_centre_mm[1],
          ),
          slot_end_mm: mirrorPoint(
            sheetPlan,
            checked.record.slot_end_mm[0],
            checked.record.slot_end_mm[1],
          ),
        };
      } else {
        keyholeRec = checked.record;
      }
    }
    // T-slot validation (v428tslotgroove): same form
    // as keyhole above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as tslot_hostile so the sim fails by name.
    let tslotRec: TslotGrooveRecord | undefined;
    let tslotHostile: string | undefined;
    if (jl.operation === "tslot") {
      const checked = validateTslotGrooveRecord(est?.tslot);
      if ("error" in checked) {
        tslotHostile = `tslot_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth -
            (checked.record.pocket_depth_mm ?? 0)) > 0.01 ||
          Math.abs(cutDepth - checked.record.floor_depth_mm) > 0.01) {
        tslotHostile =
          `tslot_record_missing: tslot layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `pocket depth ${checked.record.pocket_depth_mm ?? 0} mm + ` +
          `floor depth ${checked.record.floor_depth_mm} mm from the ` +
          "opening face/pocket floor — refusing to declare a " +
          "guessed undercut";
      } else if (((checked.record.edge === "bottom" ||
            checked.record.edge === "bottom_pocket_floor")) !==
          (side === "B")) {
        tslotHostile =
          `tslot_record_missing: tslot layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom T-slot groove flies only in the ` +
          "side-B flip setup and a top groove only from side A; " +
          "refusing to declare an undercut in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        tslotHostile =
          "tslot_record_missing: bottom tslot layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        tslotRec = {
          ...checked.record,
          entry_centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.entry_centre_mm[0],
            checked.record.entry_centre_mm[1],
          ),
          groove_end_mm: mirrorPoint(
            sheetPlan,
            checked.record.groove_end_mm[0],
            checked.record.groove_end_mm[1],
          ),
        };
      } else {
        tslotRec = checked.record;
      }
    }
    // Dovetail validation (v428dovetailgroove): same
    // form as tslot above — shared record validation
    // plus layer depths, edge/setup pairing, bottom
    // record mirrored into the flipped frame; hostile
    // stands as dovetail_hostile so the sim fails by
    // name.
    let dovetailRec: DovetailGrooveRecord | undefined;
    let dovetailHostile: string | undefined;
    if (jl.operation === "dovetail") {
      const checked = validateDovetailGrooveRecord(est?.dovetail);
      if ("error" in checked) {
        dovetailHostile = `dovetail_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth -
            (checked.record.pocket_depth_mm ?? 0)) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        dovetailHostile =
          `dovetail_record_missing: dovetail layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `pocket depth ${checked.record.pocket_depth_mm ?? 0} mm + ` +
          `depth ${checked.record.depth_mm} mm from the ` +
          "opening face/pocket floor — refusing to declare a " +
          "guessed trapezoid";
      } else if (((checked.record.edge === "bottom" ||
            checked.record.edge === "bottom_pocket_floor")) !==
          (side === "B")) {
        dovetailHostile =
          `dovetail_record_missing: dovetail layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom dovetail groove flies only in the ` +
          "side-B flip setup and a top groove only from side A; " +
          "refusing to declare a trapezoid in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        dovetailHostile =
          "dovetail_record_missing: bottom dovetail layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        dovetailRec = {
          ...checked.record,
          entry_centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.entry_centre_mm[0],
            checked.record.entry_centre_mm[1],
          ),
          groove_end_mm: mirrorPoint(
            sheetPlan,
            checked.record.groove_end_mm[0],
            checked.record.groove_end_mm[1],
          ),
        };
      } else {
        dovetailRec = checked.record;
      }
    }
    // Fluting validation (v428flutinggroove): same
    // form as dovetail above — shared record validation
    // plus layer depths, edge/setup pairing, bottom
    // record mirrored into the flipped frame; hostile
    // stands as fluting_hostile so the sim fails by
    // name.
    let flutingRec: FlutingGrooveRecord | undefined;
    let flutingHostile: string | undefined;
    if (jl.operation === "fluting") {
      const checked = validateFlutingGrooveRecord(est?.fluting);
      if ("error" in checked) {
        flutingHostile = `fluting_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth -
            (checked.record.pocket_depth_mm ?? 0)) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        flutingHostile =
          `fluting_record_missing: fluting layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `pocket depth ${checked.record.pocket_depth_mm ?? 0} / ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed channel";
      } else if ((checked.record.edge === "bottom" ||
            checked.record.edge === "bottom_pocket_floor") !==
          (side === "B")) {
        flutingHostile =
          `fluting_record_missing: fluting layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom fluting groove flies only in the ` +
          "side-B flip setup and a top groove only from side A; " +
          "refusing to declare a channel in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        flutingHostile =
          "fluting_record_missing: bottom fluting layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        flutingRec = {
          ...checked.record,
          start_centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.start_centre_mm[0],
            checked.record.start_centre_mm[1],
          ),
          end_centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_centre_mm[0],
            checked.record.end_centre_mm[1],
          ),
        };
      } else {
        flutingRec = checked.record;
      }
    }
    // Dado validation (v428dadoedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as dado_hostile so the sim fails by name.
    let dadoRec: DadoGrooveRecord | undefined;
    let dadoHostile: string | undefined;
    if (jl.operation === "dado") {
      const checked = validateDadoGrooveRecord(est?.dado);
      if ("error" in checked) {
        dadoHostile = `dado_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        dadoHostile =
          `dado_record_missing: dado layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed groove";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.width_mm) > 0.05) {
        dadoHostile =
          `dado_record_missing: dado layer diameter ${jl.diameter} mm ` +
          `does not match the record groove width ` +
          `${checked.record.width_mm} mm — refusing to declare ` +
          "a guessed groove";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        dadoHostile =
          `dado_record_missing: dado layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom dado groove flies only in the ` +
          "side-B flip setup and a top groove only from side A; " +
          "refusing to declare a groove in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        dadoHostile =
          "dado_record_missing: bottom dado layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        dadoRec = {
          ...checked.record,
          start_mm: mirrorPoint(
            sheetPlan,
            checked.record.start_mm[0],
            checked.record.start_mm[1],
          ),
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
        };
      } else {
        dadoRec = checked.record;
      }
    }
    // Mortise validation (v428mortiseedge): same form
    // as dado above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as mortise_hostile so the sim fails by name.
    let mortiseRec: MortiseEdgeRecord | undefined;
    let mortiseHostile: string | undefined;
    if (jl.operation === "mortise") {
      const checked = validateMortiseEdgeRecord(est?.mortise);
      if ("error" in checked) {
        mortiseHostile = `mortise_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        mortiseHostile =
          `mortise_record_missing: mortise layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed mortise";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.width_mm) > 0.05) {
        mortiseHostile =
          `mortise_record_missing: mortise layer diameter ${jl.diameter} mm ` +
          `does not match the record mortise width ` +
          `${checked.record.width_mm} mm — refusing to declare ` +
          "a guessed mortise";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        mortiseHostile =
          `mortise_record_missing: mortise layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom mortise flies only in the ` +
          "side-B flip setup and a top mortise only from side A; " +
          "refusing to declare a mortise in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        mortiseHostile =
          "mortise_record_missing: bottom mortise layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        mortiseRec = {
          ...checked.record,
          start_mm: mirrorPoint(
            sheetPlan,
            checked.record.start_mm[0],
            checked.record.start_mm[1],
          ),
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
        };
      } else {
        mortiseRec = checked.record;
      }
    }
    // Tenon validation (v428tenonedge): same form
    // as dado above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as tenon_hostile so the sim fails by name.
    let tenonRec: TenonEdgeRecord | undefined;
    let tenonHostile: string | undefined;
    if (jl.operation === "tenon") {
      const checked = validateTenonEdgeRecord(est?.tenon);
      if ("error" in checked) {
        tenonHostile = `tenon_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.cheek_depth_mm) > 0.01) {
        tenonHostile =
          `tenon_record_missing: tenon layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.cheek_depth_mm} mm — refusing to ` +
          "declare a guessed tenon";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.width_mm) > 0.05) {
        tenonHostile =
          `tenon_record_missing: tenon layer diameter ${jl.diameter} mm ` +
          `does not match the record tenon width ` +
          `${checked.record.width_mm} mm — refusing to declare ` +
          "a guessed tenon";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        tenonHostile =
          `tenon_record_missing: tenon layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom cheek flies only in the ` +
          "side-B flip setup and a top cheek only from side A; " +
          "refusing to declare a tenon in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        tenonHostile =
          "tenon_record_missing: bottom tenon layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        tenonRec = {
          ...checked.record,
          shoulder_mm: mirrorPoint(
            sheetPlan,
            checked.record.shoulder_mm[0],
            checked.record.shoulder_mm[1],
          ),
          tip_mm: mirrorPoint(
            sheetPlan,
            checked.record.tip_mm[0],
            checked.record.tip_mm[1],
          ),
        };
      } else {
        tenonRec = checked.record;
      }
    }
    // Biscuit validation (v428biscuitslot): same form
    // as dado above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as biscuit_hostile so the sim fails by name.
    let biscuitRec: BiscuitSlotRecord | undefined;
    let biscuitHostile: string | undefined;
    if (jl.operation === "biscuit") {
      const checked = validateBiscuitSlotRecord(est?.biscuit);
      if ("error" in checked) {
        biscuitHostile = `biscuit_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        biscuitHostile =
          `biscuit_record_missing: biscuit layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed biscuit";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.width_mm) > 0.05) {
        biscuitHostile =
          `biscuit_record_missing: biscuit layer diameter ${jl.diameter} mm ` +
          `does not match the record biscuit width ` +
          `${checked.record.width_mm} mm — refusing to declare ` +
          "a guessed biscuit";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        biscuitHostile =
          `biscuit_record_missing: biscuit layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom biscuit flies only in the ` +
          "side-B flip setup and a top biscuit only from side A; " +
          "refusing to declare a biscuit in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        biscuitHostile =
          "biscuit_record_missing: bottom biscuit layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        biscuitRec = {
          ...checked.record,
          start_mm: mirrorPoint(
            sheetPlan,
            checked.record.start_mm[0],
            checked.record.start_mm[1],
          ),
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
        };
      } else {
        biscuitRec = checked.record;
      }
    }
    // Pocket-screw validation (v428pocketscrew): same
    // form as biscuit above — shared record validation
    // plus layer depths, edge/setup pairing, bottom
    // record mirrored into the flipped frame; hostile
    // stands as pocketscrew_hostile so the sim fails
    // by name.
    let pocketScrewRec: PocketScrewRecord | undefined;
    let pocketScrewHostile: string | undefined;
    if (jl.operation === "pocketscrew") {
      const checked = validatePocketScrewRecord(est?.pocketscrew);
      if ("error" in checked) {
        pocketScrewHostile = `pocketscrew_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.pilot_depth_mm) > 0.01) {
        pocketScrewHostile =
          `pocketscrew_record_missing: pocketscrew layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `pilot depth ${checked.record.pilot_depth_mm} mm — refusing to ` +
          "declare a guessed pocket-screw slot";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.pilot_width_mm) > 0.05) {
        pocketScrewHostile =
          `pocketscrew_record_missing: pocketscrew layer diameter ${jl.diameter} mm ` +
          `does not match the record pilot width ` +
          `${checked.record.pilot_width_mm} mm — refusing to declare ` +
          "a guessed pocket-screw slot";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        pocketScrewHostile =
          `pocketscrew_record_missing: pocketscrew layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom pocket-screw slot flies only in the ` +
          "side-B flip setup and a top slot only from side A; " +
          "refusing to declare a pocket-screw slot in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        pocketScrewHostile =
          "pocketscrew_record_missing: bottom pocketscrew layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        pocketScrewRec = {
          ...checked.record,
          entry_mm: mirrorPoint(
            sheetPlan,
            checked.record.entry_mm[0],
            checked.record.entry_mm[1],
          ),
          seat_mm: mirrorPoint(
            sheetPlan,
            checked.record.seat_mm[0],
            checked.record.seat_mm[1],
          ),
          exit_mm: mirrorPoint(
            sheetPlan,
            checked.record.exit_mm[0],
            checked.record.exit_mm[1],
          ),
        };
      } else {
        pocketScrewRec = checked.record;
      }
    }
    // Hinge cup validation (v428hingecup): same form
    // as biscuit above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as hingecup_hostile so the sim fails by name.
    let hingecupRec: HingeCupRecord | undefined;
    let hingecupHostile: string | undefined;
    if (jl.operation === "hingecup") {
      const checked = validateHingeCupRecord(est?.hingecup);
      if ("error" in checked) {
        hingecupHostile = `hingecup_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        hingecupHostile =
          `hingecup_record_missing: hingecup layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed hinge cup";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.cup_dia_mm) > 0.05) {
        hingecupHostile =
          `hingecup_record_missing: hingecup layer diameter ${jl.diameter} mm ` +
          `does not match the record cup dia ` +
          `${checked.record.cup_dia_mm} mm — refusing to declare ` +
          "a guessed hinge cup";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        hingecupHostile =
          `hingecup_record_missing: hingecup layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom hinge cup flies only in the ` +
          "side-B flip setup and a top hinge cup only from side A; " +
          "refusing to declare a hinge cup in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        hingecupHostile =
          "hingecup_record_missing: bottom hinge cup layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        hingecupRec = {
          ...checked.record,
          centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.centre_mm[0],
            checked.record.centre_mm[1],
          ),
          pilot_centres_mm: [
            mirrorPoint(
              sheetPlan,
              checked.record.pilot_centres_mm[0][0],
              checked.record.pilot_centres_mm[0][1],
            ),
            mirrorPoint(
              sheetPlan,
              checked.record.pilot_centres_mm[1][0],
              checked.record.pilot_centres_mm[1][1],
            ),
          ],
        };
      } else {
        hingecupRec = checked.record;
      }
    }
    // Cam lock validation (v428camlock): same form
    // as biscuit above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as camlock_hostile so the sim fails by name.
    let camlockRec: CamLockRecord | undefined;
    let camlockHostile: string | undefined;
    if (jl.operation === "camlock") {
      const checked = validateCamLockRecord(est?.camlock);
      if ("error" in checked) {
        camlockHostile = `camlock_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        camlockHostile =
          `camlock_record_missing: camlock layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed cam lock";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.housing_dia_mm) > 0.05) {
        camlockHostile =
          `camlock_record_missing: camlock layer diameter ${jl.diameter} mm ` +
          `does not match the record housing dia ` +
          `${checked.record.housing_dia_mm} mm — refusing to declare ` +
          "a guessed cam lock";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        camlockHostile =
          `camlock_record_missing: camlock layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom cam lock flies only in the ` +
          "side-B flip setup and a top cam lock only from side A; " +
          "refusing to declare a cam lock in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        camlockHostile =
          "camlock_record_missing: bottom cam lock layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        camlockRec = {
          ...checked.record,
          centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.centre_mm[0],
            checked.record.centre_mm[1],
          ),
          bolt_centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.bolt_centre_mm[0],
            checked.record.bolt_centre_mm[1],
          ),
        };
      } else {
        camlockRec = checked.record;
      }
    }
    // Shelf-pin validation (v428shelfpin): same form
    // as hingecup above — shared record validation
    // plus layer depths/diameter, edge/setup pairing,
    // bottom record mirrored into the flipped frame;
    // hostile stands as shelfpin_hostile so the sim
    // fails by name.
    let shelfpinRec: ShelfPinRecord | undefined;
    let shelfpinHostile: string | undefined;
    if (jl.operation === "shelfpin") {
      const checked = validateShelfPinRecord(est?.shelfpin);
      if ("error" in checked) {
        shelfpinHostile = `shelfpin_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        shelfpinHostile =
          `shelfpin_record_missing: shelfpin layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed shelf-pin row";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.hole_dia_mm) > 0.05) {
        shelfpinHostile =
          `shelfpin_record_missing: shelfpin layer diameter ${jl.diameter} mm ` +
          `does not match the record hole dia ` +
          `${checked.record.hole_dia_mm} mm — refusing to declare ` +
          "a guessed shelf-pin row";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        shelfpinHostile =
          `shelfpin_record_missing: shelfpin layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom shelf-pin row flies only in the ` +
          "side-B flip setup and a top row only from side A; " +
          "refusing to declare a shelf-pin row in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        shelfpinHostile =
          "shelfpin_record_missing: bottom shelf-pin layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        shelfpinRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        shelfpinRec = checked.record;
      }
    }
    // Fold V-groove validation (v428foldvgroove): same
    // form as fluting above — shared record validation
    // plus layer depths/diameter, edge/setup pairing,
    // bottom record mirrored into the flipped frame;
    // hostile stands as foldvgroove_hostile so the sim
    // fails by name.
    let foldvgrooveRec: FoldVgrooveRecord | undefined;
    let foldvgrooveHostile: string | undefined;
    if (jl.operation === "foldvgroove") {
      const checked = validateFoldVgrooveRecord(est?.foldvgroove);
      if ("error" in checked) {
        foldvgrooveHostile = `foldvgroove_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        foldvgrooveHostile =
          `foldvgroove_record_missing: foldvgroove layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed fold groove";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.width_mm) > 0.05) {
        foldvgrooveHostile =
          `foldvgroove_record_missing: foldvgroove layer diameter ${jl.diameter} mm ` +
          `does not match the record opening width ` +
          `${checked.record.width_mm} mm — refusing to declare ` +
          "a guessed fold groove";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        foldvgrooveHostile =
          `foldvgroove_record_missing: foldvgroove layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom fold groove flies only in the ` +
          "side-B flip setup and a top groove only from side A; " +
          "refusing to declare a fold groove in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        foldvgrooveHostile =
          "foldvgroove_record_missing: bottom fold groove layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        foldvgrooveRec = {
          ...checked.record,
          start_mm: mirrorPoint(
            sheetPlan,
            checked.record.start_mm[0],
            checked.record.start_mm[1],
          ),
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
        };
      } else {
        foldvgrooveRec = checked.record;
      }
    }
    // Vent slot validation (v428ventslot): same form
    // as shelfpin above — shared record validation
    // plus layer depths/diameter, edge/setup pairing,
    // bottom record mirrored into the flipped frame;
    // hostile stands as ventslot_hostile so the sim
    // fails by name.
    let ventslotRec: VentSlotRecord | undefined;
    let ventslotHostile: string | undefined;
    if (jl.operation === "ventslot") {
      const checked = validateVentSlotRecord(est?.ventslot);
      if ("error" in checked) {
        ventslotHostile = `ventslot_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        ventslotHostile =
          `ventslot_record_missing: ventslot layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed vent array";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.slot_width_mm) > 0.05) {
        ventslotHostile =
          `ventslot_record_missing: ventslot layer diameter ${jl.diameter} mm ` +
          `does not match the record slot width ` +
          `${checked.record.slot_width_mm} mm — refusing to declare ` +
          "a guessed vent array";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        ventslotHostile =
          `ventslot_record_missing: ventslot layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom vent array flies only in the ` +
          "side-B flip setup and a top array only from side A; " +
          "refusing to declare a vent array in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        ventslotHostile =
          "ventslot_record_missing: bottom vent slot layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        ventslotRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        ventslotRec = checked.record;
      }
    }
    // O-ring groove validation (v428orringgroove):
    // same form as ventslot above — shared record
    // validation plus layer depths/diameter, edge/
    // setup pairing, bottom record mirrored into the
    // flipped frame; hostile stands as
    // orringgroove_hostile so the sim fails by name.
    let orringgrooveRec: OrringGrooveRecord | undefined;
    let orringgrooveHostile: string | undefined;
    if (jl.operation === "orringgroove") {
      const checked = validateOrringGrooveRecord(est?.orringgroove);
      if ("error" in checked) {
        orringgrooveHostile = `orringgroove_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        orringgrooveHostile =
          `orringgroove_record_missing: orringgroove layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed O-ring groove";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - 2 * checked.record.outer_radius_mm) > 0.05) {
        orringgrooveHostile =
          `orringgroove_record_missing: orringgroove layer diameter ${jl.diameter} mm ` +
          `does not match the record outer dia ` +
          `${(2 * checked.record.outer_radius_mm).toFixed(2)} mm — refusing to declare ` +
          "a guessed O-ring groove";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        orringgrooveHostile =
          `orringgroove_record_missing: orringgroove layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom O-ring groove flies only in the ` +
          "side-B flip setup and a top groove only from side A; " +
          "refusing to declare a groove in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        orringgrooveHostile =
          "orringgroove_record_missing: bottom O-ring groove layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        orringgrooveRec = {
          ...checked.record,
          centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.centre_mm[0],
            checked.record.centre_mm[1],
          ),
        };
      } else {
        orringgrooveRec = checked.record;
      }
    }
    // Kerf bend validation (v428kerfbend): same form
    // as shelfpin above — shared record validation
    // plus layer depths/diameter, edge/setup pairing,
    // bottom record mirrored into the flipped frame;
    // hostile stands as kerfbend_hostile so the sim
    // fails by name.
    let kerfbendRec: KerfBendRecord | undefined;
    let kerfbendHostile: string | undefined;
    if (jl.operation === "kerfbend") {
      const checked = validateKerfBendRecord(est?.kerfbend);
      if ("error" in checked) {
        kerfbendHostile = `kerfbend_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        kerfbendHostile =
          `kerfbend_record_missing: kerfbend layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed kerf pattern";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.slot_width_mm) > 0.05) {
        kerfbendHostile =
          `kerfbend_record_missing: kerfbend layer diameter ${jl.diameter} mm ` +
          `does not match the record slot width ` +
          `${checked.record.slot_width_mm} mm — refusing to declare ` +
          "a guessed kerf pattern";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        kerfbendHostile =
          `kerfbend_record_missing: kerfbend layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom kerf pattern flies only in the ` +
          "side-B flip setup and a top array only from side A; " +
          "refusing to declare a kerf pattern in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        kerfbendHostile =
          "kerfbend_record_missing: bottom kerf bend layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        kerfbendRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        kerfbendRec = checked.record;
      }
    }
    // Common-line validation (v428commonline): shared
    // record validation plus layer depths/diameter and
    // side-A pairing; hostile stands as
    // commonline_hostile so the sim fails by name.
    let commonlineRec: CommonLineRecord | undefined;
    let commonlineHostile: string | undefined;
    if (jl.operation === "commonline") {
      const checked = validateCommonLineRecord(est?.commonline);
      if ("error" in checked) {
        commonlineHostile = `commonline_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.thickness_mm) > 0.01) {
        commonlineHostile =
          `commonline_record_missing: commonline layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `thickness ${checked.record.thickness_mm} mm — refusing to ` +
          "declare a guessed shared edge";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.tool_dia_mm) > 0.05) {
        commonlineHostile =
          `commonline_record_missing: commonline layer diameter ${jl.diameter} mm ` +
          `does not match the record kerf dia ` +
          `${checked.record.tool_dia_mm} mm — refusing to declare ` +
          "a guessed shared edge";
      } else if (side === "B") {
        commonlineHostile =
          "commonline_record_missing: commonline layer is dispositioned " +
          "side B — the shared edge flies only from side A, before the " +
          "remaining profiles; refusing to declare it in the wrong setup";
      } else {
        commonlineRec = checked.record;
      }
    }
    // Pencil trace validation (v428penciltrace):
    // same form as kerfbend above — shared record
    // validation plus layer depths/diameter, edge/
    // setup pairing, bottom record mirrored into the
    // flipped frame; hostile stands as
    // penciltrace_hostile so the sim fails by name.
    let penciltraceRec: PencilTraceRecord | undefined;
    let penciltraceHostile: string | undefined;
    if (jl.operation === "penciltrace") {
      const checked = validatePencilTraceRecord(est?.penciltrace);
      if ("error" in checked) {
        penciltraceHostile = `penciltrace_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        penciltraceHostile =
          `penciltrace_record_missing: penciltrace layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed valley";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.opening_width_mm) > 0.05) {
        penciltraceHostile =
          `penciltrace_record_missing: penciltrace layer diameter ${jl.diameter} mm ` +
          `does not match the record opening width ` +
          `${checked.record.opening_width_mm} mm — refusing to declare ` +
          "a guessed valley";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        penciltraceHostile =
          `penciltrace_record_missing: penciltrace layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom valley flies only in the ` +
          "side-B flip setup and a top valley only from side A; " +
          "refusing to declare a valley in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        penciltraceHostile =
          "penciltrace_record_missing: bottom pencil trace layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const mirrored = [
          mirrorPoint(sheetPlan, checked.record.start_mm[0], checked.record.start_mm[1]),
          mirrorPoint(sheetPlan, checked.record.end_mm[0], checked.record.end_mm[1]),
        ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        penciltraceRec = {
          ...checked.record,
          start_mm: mirrored[0]!,
          end_mm: mirrored[1]!,
        };
      } else {
        penciltraceRec = checked.record;
      }
    }
    // Waterline validation (v428waterline): same form
    // as penciltrace above — shared record validation
    // plus layer depths/diameter, edge/setup pairing,
    // bottom record mirrored into the flipped frame;
    // hostile stands as waterline_hostile so the sim
    // fails by name.
    let waterlineRec: WaterlineRecord | undefined;
    let waterlineHostile: string | undefined;
    if (jl.operation === "waterline") {
      const checked = validateWaterlineRecord(est?.waterline);
      if ("error" in checked) {
        waterlineHostile = `waterline_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        waterlineHostile =
          `waterline_record_missing: waterline layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed crater";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.opening_radius_mm * 2) > 0.05) {
        waterlineHostile =
          `waterline_record_missing: waterline layer diameter ${jl.diameter} mm ` +
          `does not match the record opening diameter ` +
          `${checked.record.opening_radius_mm * 2} mm — refusing to declare ` +
          "a guessed crater";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        waterlineHostile =
          `waterline_record_missing: waterline layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom crater flies only in the ` +
          "side-B flip setup and a top crater only from side A; " +
          "refusing to declare a crater in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        waterlineHostile =
          "waterline_record_missing: bottom waterline layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        waterlineRec = {
          ...checked.record,
          centre_mm: mirrorPoint(
            sheetPlan,
            checked.record.centre_mm[0], checked.record.centre_mm[1]),
        };
      } else {
        waterlineRec = checked.record;
      }
    }
    // Flowline validation (v428flowline): same form
    // as penciltrace above — shared record validation
    // plus layer depths/diameter, edge/setup pairing,
    // bottom record mirrored into the flipped frame;
    // hostile stands as flowline_hostile so the sim
    // fails by name.
    let flowlineRec: FlowlineRecord | undefined;
    let flowlineHostile: string | undefined;
    if (jl.operation === "flowline") {
      const checked = validateFlowlineRecord(est?.flowline);
      if ("error" in checked) {
        flowlineHostile = `flowline_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        flowlineHostile =
          `flowline_record_missing: flowline layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `depth ${checked.record.depth_mm} mm — refusing to ` +
          "declare a guessed trough";
      } else if (Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) - checked.record.boundary_span_mm) > 0.05) {
        flowlineHostile =
          `flowline_record_missing: flowline layer diameter ${jl.diameter} mm ` +
          `does not match the record boundary span ` +
          `${checked.record.boundary_span_mm} mm — refusing to declare ` +
          "a guessed trough";
      } else if ((checked.record.edge === "bottom") !==
          (side === "B")) {
        flowlineHostile =
          `flowline_record_missing: flowline layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom trough flies only in the ` +
          "side-B flip setup and a top trough only from side A; " +
          "refusing to declare a trough in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        flowlineHostile =
          "flowline_record_missing: bottom flowline layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const mirrored = [
          mirrorPoint(sheetPlan, checked.record.start_mm[0], checked.record.start_mm[1]),
          mirrorPoint(sheetPlan, checked.record.end_mm[0], checked.record.end_mm[1]),
        ].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        flowlineRec = {
          ...checked.record,
          start_mm: mirrored[0]!,
          end_mm: mirrored[1]!,
        };
      } else {
        flowlineRec = checked.record;
      }
    }
    // Peck drill validation (v428peckdrill): shared
    // record validation plus layer dia/depths, edge/
    // setup pairing, bottom centres mirrored; hostile
    // stands as peckdrill_hostile so sim fails by name.
    let peckdrillRec: PeckDrillRecord | undefined;
    let peckdrillHostile: string | undefined;
    if (jl.operation === "drill" && est?.peckdrill !== undefined) {
      const checked = validatePeckDrillRecord(est.peckdrill);
      if ("error" in checked) {
        peckdrillHostile = `peckdrill_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth - checked.record.start_depth_mm) > 0.01 ||
          Math.abs(cutDepth - checked.record.hole_depth_mm) > 0.01 ||
          Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) -
            checked.record.hole_dia_mm) > 0.05) {
        peckdrillHostile =
          `peckdrill_record_missing: peckdrill layer dia/start/cut ` +
          `${jl.diameter}/${startDepth}/${cutDepth} mm do not match ` +
          `the record ${checked.record.hole_dia_mm}/` +
          `${checked.record.start_depth_mm}/` +
          `${checked.record.hole_depth_mm} mm — refusing to ` +
          "declare a guessed cycle";
      } else if (checked.record.through !== (floorZ <= 0.05)) {
        peckdrillHostile =
          `peckdrill_record_missing: peckdrill record through=` +
          `${checked.record.through} but hole bottom Z ${floorZ} ` +
          "disagrees — refusing to declare a guessed cycle";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        peckdrillHostile =
          `peckdrill_record_missing: peckdrill layer edge is ` +
          `${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom deep hole flies only in the ` +
          "side-B flip setup and a top hole only from side A";
      } else if (side === "B" && !sheetPlan) {
        peckdrillHostile =
          "peckdrill_record_missing: bottom peckdrill layer has " +
          "no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        peckdrillRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        peckdrillRec = checked.record;
      }
    }
    // Spot drill validation (v428spotdrill): shared
    // record validation plus layer dia/depths, edge/
    // setup pairing, bottom centres mirrored; hostile
    // stands as spotdrill_hostile so sim fails by name.
    let spotdrillRec: SpotDrillRecord | undefined;
    let spotdrillHostile: string | undefined;
    if (jl.operation === "spotdrill") {
      const checked = validateSpotDrillRecord(est?.spotdrill);
      if ("error" in checked) {
        spotdrillHostile = `spotdrill_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth - checked.record.start_depth_mm) > 0.01 ||
          Math.abs(cutDepth - checked.record.spot_depth_mm) > 0.01 ||
          Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) -
            checked.record.spot_dia_mm) > 0.05) {
        spotdrillHostile =
          `spotdrill_record_missing: spotdrill layer dia/start/cut ` +
          `${jl.diameter}/${startDepth}/${cutDepth} mm do not match ` +
          `the record ${checked.record.spot_dia_mm}/` +
          `${checked.record.start_depth_mm}/` +
          `${checked.record.spot_depth_mm} mm — refusing to ` +
          "declare a guessed spot";
      } else if (!layers.some((q) =>
          q.operation === "drill" &&
          (Math.abs((typeof q.diameter === "number" ? q.diameter : -1) -
            checked.record.hole_dia_mm) <= 0.05 ||
            // Reamer finish (v428reamerfinish): spot
            // locates the undersize drill a reamer
            // layer names for this hole.
            layers.some((w) => w.operation === "reamerfinish" &&
              typeof (w.est as { reamerfinish?: { hole_dia_mm?: unknown; drill_dia_mm?: unknown } } | undefined)?.reamerfinish?.hole_dia_mm === "number" &&
              Math.abs(((w.est as { reamerfinish: { hole_dia_mm: number; drill_dia_mm: number } }).reamerfinish.hole_dia_mm) -
                checked.record.hole_dia_mm) <= 0.05 &&
              Math.abs(((w.est as { reamerfinish: { hole_dia_mm: number; drill_dia_mm: number } }).reamerfinish.drill_dia_mm) -
                (typeof q.diameter === "number" ? q.diameter : -1)) <= 0.05)) &&
          Math.abs(num(q.cut_depth, "drill.cut_depth") -
            checked.record.hole_depth_mm) <= 0.05 &&
          Math.abs(num(q.start_depth, "drill.start_depth") -
            checked.record.start_depth_mm) <= 0.05 &&
          Array.isArray(q.centres) &&
          (q.centres as [number, number][]).some(([x, y]) =>
            checked.record.centres_mm.some(([cx, cy]) =>
              Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05)))) {
        spotdrillHostile =
          `spotdrill_record_missing: spotdrill record hole ` +
          `dia/depth/start ${checked.record.hole_dia_mm}/` +
          `${checked.record.hole_depth_mm}/` +
          `${checked.record.start_depth_mm} matches no drill ` +
          "layer at its centres — refusing to declare a " +
          "guessed spot";
      } else if (checked.record.through !==
          (zTop - checked.record.hole_depth_mm <= 0.05)) {
        spotdrillHostile =
          `spotdrill_record_missing: spotdrill record through=` +
          `${checked.record.through} but hole bottom Z ` +
          `${zTop - checked.record.hole_depth_mm} disagrees — ` +
          "refusing to declare a guessed spot";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        spotdrillHostile =
          `spotdrill_record_missing: spotdrill layer edge is ` +
          `${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom spot flies only in the ` +
          "side-B flip setup and a top spot only from side A";
      } else if (side === "B" && !sheetPlan) {
        spotdrillHostile =
          "spotdrill_record_missing: bottom spotdrill layer has " +
          "no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        spotdrillRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        spotdrillRec = checked.record;
      }
    }
    // Reamer finish validation (v428reamerfinish):
    // shared record validation plus layer dia/depths,
    // undersize drill layer match, edge/setup pairing,
    // bottom centres mirrored; hostile stands as
    // reamerfinish_hostile so sim fails by name.
    let reamerfinishRec: ReamerFinishRecord | undefined;
    let reamerfinishHostile: string | undefined;
    if (jl.operation === "reamerfinish") {
      const checked = validateReamerFinishRecord(est?.reamerfinish);
      if ("error" in checked) {
        reamerfinishHostile =
          `reamerfinish_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth - checked.record.start_depth_mm) > 0.01 ||
          Math.abs(cutDepth - checked.record.hole_depth_mm) > 0.01 ||
          Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) -
            checked.record.hole_dia_mm) > 0.05) {
        reamerfinishHostile =
          `reamerfinish_record_missing: reamerfinish layer dia/start/cut ` +
          `${jl.diameter}/${startDepth}/${cutDepth} mm do not match ` +
          `the record ${checked.record.hole_dia_mm}/` +
          `${checked.record.start_depth_mm}/` +
          `${checked.record.hole_depth_mm} mm — refusing to ` +
          "declare a guessed reamer finish";
      } else if (!layers.some((q) =>
          q.operation === "drill" &&
          Math.abs((typeof q.diameter === "number" ? q.diameter : -1) -
            checked.record.drill_dia_mm) <= 0.05 &&
          Math.abs(num(q.cut_depth, "drill.cut_depth") -
            checked.record.hole_depth_mm) <= 0.05 &&
          Math.abs(num(q.start_depth, "drill.start_depth") -
            checked.record.start_depth_mm) <= 0.05 &&
          Array.isArray(q.centres) &&
          (q.centres as [number, number][]).some(([x, y]) =>
            checked.record.centres_mm.some(([cx, cy]) =>
              Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05)))) {
        reamerfinishHostile =
          `reamerfinish_record_missing: reamerfinish record drill ` +
          `dia/depth/start ${checked.record.drill_dia_mm}/` +
          `${checked.record.hole_depth_mm}/` +
          `${checked.record.start_depth_mm} matches no undersize ` +
          "drill layer at its centres — refusing to declare a " +
          "guessed reamer finish";
      } else if (checked.record.through !== (floorZ <= 0.05)) {
        reamerfinishHostile =
          `reamerfinish_record_missing: reamerfinish record through=` +
          `${checked.record.through} but hole bottom Z ${floorZ} ` +
          "disagrees — refusing to declare a guessed reamer finish";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        reamerfinishHostile =
          `reamerfinish_record_missing: reamerfinish layer edge is ` +
          `${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom reamer flies only in the ` +
          "side-B flip setup and a top reamer only from side A";
      } else if (side === "B" && !sheetPlan) {
        reamerfinishHostile =
          "reamerfinish_record_missing: bottom reamerfinish layer " +
          "has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        reamerfinishRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        reamerfinishRec = checked.record;
      }
    }

    // Rigid tapping validation (v428rigidtapping):
    // shared record validation plus layer dia/depths,
    // tap-drill layer match, edge/setup pairing,
    // bottom centres mirrored; hostile stands as
    // rigidtapping_hostile so sim fails by name.
    let rigidtappingRec: RigidTappingRecord | undefined;
    let rigidtappingHostile: string | undefined;
    if (jl.operation === "rigidtapping") {
      const checked = validateRigidTappingRecord(est?.rigidtapping);
      if ("error" in checked) {
        rigidtappingHostile =
          `rigidtapping_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth - checked.record.start_depth_mm) > 0.01 ||
          Math.abs(cutDepth - checked.record.reversal_depth_mm) > 0.01 ||
          Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) -
            checked.record.major_dia_mm) > 0.05) {
        rigidtappingHostile =
          `rigidtapping_record_missing: rigidtapping layer dia/start/cut ` +
          `${jl.diameter}/${startDepth}/${cutDepth} mm do not match ` +
          `the record ${checked.record.major_dia_mm}/` +
          `${checked.record.start_depth_mm}/` +
          `${checked.record.reversal_depth_mm} mm — refusing to ` +
          "declare a guessed tap cycle";
      } else if (!layers.some((q) =>
          q.operation === "drill" &&
          Math.abs((typeof q.diameter === "number" ? q.diameter : -1) -
            checked.record.hole_dia_mm) <= 0.05 &&
          Math.abs(num(q.cut_depth, "drill.cut_depth") -
            checked.record.hole_depth_mm) <= 0.05 &&
          Math.abs(num(q.start_depth, "drill.start_depth") -
            checked.record.start_depth_mm) <= 0.05 &&
          Array.isArray(q.centres) &&
          (q.centres as [number, number][]).some(([x, y]) =>
            checked.record.centres_mm.some(([cx, cy]) =>
              Math.abs(x - cx) <= 0.05 && Math.abs(y - cy) <= 0.05)))) {
        rigidtappingHostile =
          `rigidtapping_record_missing: rigidtapping record tap-drill ` +
          `dia/depth/start ${checked.record.hole_dia_mm}/` +
          `${checked.record.hole_depth_mm}/` +
          `${checked.record.start_depth_mm} matches no tap-drill ` +
          "layer at its centres — refusing to declare a " +
          "guessed tap cycle";
      } else if (checked.record.through !== (floorZ <= 0.05)) {
        rigidtappingHostile =
          `rigidtapping_record_missing: rigidtapping record through=` +
          `${checked.record.through} but reversal bottom Z ${floorZ} ` +
          "disagrees — refusing to declare a guessed tap cycle";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        rigidtappingHostile =
          `rigidtapping_record_missing: rigidtapping layer edge is ` +
          `${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom tap flies only in the ` +
          "side-B flip setup and a top tap only from side A";
      } else if (side === "B" && !sheetPlan) {
        rigidtappingHostile =
          "rigidtapping_record_missing: bottom rigidtapping layer " +
          "has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        rigidtappingRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        rigidtappingRec = checked.record;
      }
    }
    // Helical bore validation (v428helicalbore):
    // shared record validation plus layer dia/depths,
    // edge/setup pairing, bottom centres mirrored;
    // hostile stands as helicalbore_hostile so sim
    // fails by name.
    let helicalboreRec: HelicalBoreRecord | undefined;
    let helicalboreHostile: string | undefined;
    if (jl.operation === "drill" && est?.helicalbore !== undefined) {
      const checked = validateHelicalBoreRecord(est.helicalbore);
      if ("error" in checked) {
        helicalboreHostile = `helicalbore_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth - checked.record.start_depth_mm) > 0.01 ||
          Math.abs(cutDepth - checked.record.bore_depth_mm) > 0.01 ||
          Math.abs((typeof jl.diameter === "number" ? jl.diameter : -1) -
            checked.record.bore_dia_mm) > 0.05) {
        helicalboreHostile =
          `helicalbore_record_missing: helicalbore layer dia/start/cut ` +
          `${jl.diameter}/${startDepth}/${cutDepth} mm do not match ` +
          `the record ${checked.record.bore_dia_mm}/` +
          `${checked.record.start_depth_mm}/` +
          `${checked.record.bore_depth_mm} mm — refusing to ` +
          "declare a guessed helix";
      } else if (checked.record.through !== (floorZ <= 0.05)) {
        helicalboreHostile =
          `helicalbore_record_missing: helicalbore record through=` +
          `${checked.record.through} but bore bottom Z ${floorZ} ` +
          "disagrees — refusing to declare a guessed helix";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        helicalboreHostile =
          `helicalbore_record_missing: helicalbore layer edge is ` +
          `${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom bore flies only in the ` +
          "side-B flip setup and a top bore only from side A";
      } else if (side === "B" && !sheetPlan) {
        helicalboreHostile =
          "helicalbore_record_missing: bottom helicalbore layer has " +
          "no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        helicalboreRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) =>
            mirrorPoint(sheetPlan, x, y)),
        };
      } else {
        helicalboreRec = checked.record;
      }
    }
    // Trochoidal slot validation (v428trochoidalslot):
    // shared record validation plus layer depths,
    // edge/setup pairing, bottom slot rects mirrored;
    // hostile stands as trochoidalslot_hostile so sim
    // fails by name.
    let trochoidalslotRec: TrochoidalSlotRecord | undefined;
    let trochoidalslotHostile: string | undefined;
    if (jl.operation === "pocket" && est?.trochoidalslot !== undefined) {
      const checked = validateTrochoidalSlotRecord(est.trochoidalslot);
      if ("error" in checked) {
        trochoidalslotHostile =
          `trochoidalslot_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.slot_depth_mm) > 0.01) {
        trochoidalslotHostile =
          `trochoidalslot_record_missing: trochoidalslot layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.slot_depth_mm} mm — ` +
          "refusing to declare guessed loops";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        trochoidalslotHostile =
          `trochoidalslot_record_missing: trochoidalslot layer edge ` +
          `is ${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom slot flies only in the side-B ` +
          "flip setup and a top slot only from side A";
      } else if (side === "B" && !sheetPlan) {
        trochoidalslotHostile =
          "trochoidalslot_record_missing: bottom trochoidalslot " +
          "layer has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        trochoidalslotRec = {
          ...checked.record,
          slots_mm: checked.record.slots_mm.map(([x0, y0, x1, y1]) => {
            const [ax, ay] = mirrorPoint(sheetPlan, x0, y0);
            const [bx, by] = mirrorPoint(sheetPlan, x1, y1);
            return [
              Math.min(ax, bx), Math.min(ay, by),
              Math.max(ax, bx), Math.max(ay, by),
            ] as [number, number, number, number];
          }),
        };
      } else {
        trochoidalslotRec = checked.record;
      }
    }
    // Ramp entry validation (v428rampentry): shared
    // record validation plus layer depths, edge/setup
    // pairing, bottom pocket rects mirrored; hostile
    // stands as rampentry_hostile so sim fails by
    // name.
    let rampentryRec: RampEntryRecord | undefined;
    let rampentryHostile: string | undefined;
    if (jl.operation === "pocket" && est?.rampentry !== undefined) {
      const checked = validateRampEntryRecord(est.rampentry);
      if ("error" in checked) {
        rampentryHostile =
          `rampentry_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.pocket_depth_mm) > 0.01) {
        rampentryHostile =
          `rampentry_record_missing: rampentry layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.pocket_depth_mm} mm — ` +
          "refusing to declare a guessed entry";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        rampentryHostile =
          `rampentry_record_missing: rampentry layer edge ` +
          `is ${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom pocket flies only in the side-B ` +
          "flip setup and a top pocket only from side A";
      } else if (side === "B" && !sheetPlan) {
        rampentryHostile =
          "rampentry_record_missing: bottom rampentry " +
          "layer has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        rampentryRec = {
          ...checked.record,
          pockets_mm: checked.record.pockets_mm.map(([x0, y0, x1, y1]) => {
            const [ax, ay] = mirrorPoint(sheetPlan, x0, y0);
            const [bx, by] = mirrorPoint(sheetPlan, x1, y1);
            return [
              Math.min(ax, bx), Math.min(ay, by),
              Math.max(ax, bx), Math.max(ay, by),
            ] as [number, number, number, number];
          }),
        };
      } else {
        rampentryRec = checked.record;
      }
    }
    // Plunge roughing validation (v428plungeroughing): shared
    // record validation plus layer depths, edge/setup
    // pairing, bottom pocket rects mirrored; hostile
    // stands as plungeroughing_hostile so sim fails by
    // name.
    let plungeroughingRec: PlungeRoughingRecord | undefined;
    let plungeroughingHostile: string | undefined;
    if (jl.operation === "pocket" && est?.plungeroughing !== undefined) {
      const checked = validatePlungeRoughingRecord(est.plungeroughing);
      if ("error" in checked) {
        plungeroughingHostile =
          `plungeroughing_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.pocket_depth_mm) > 0.01) {
        plungeroughingHostile =
          `plungeroughing_record_missing: plungeroughing layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.pocket_depth_mm} mm — ` +
          "refusing to declare a guessed grid";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        plungeroughingHostile =
          `plungeroughing_record_missing: plungeroughing layer edge ` +
          `is ${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom pocket flies only in the side-B ` +
          "flip setup and a top pocket only from side A";
      } else if (side === "B" && !sheetPlan) {
        plungeroughingHostile =
          "plungeroughing_record_missing: bottom plungeroughing " +
          "layer has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        plungeroughingRec = {
          ...checked.record,
          pockets_mm: checked.record.pockets_mm.map(([x0, y0, x1, y1]) => {
            const [ax, ay] = mirrorPoint(sheetPlan, x0, y0);
            const [bx, by] = mirrorPoint(sheetPlan, x1, y1);
            return [
              Math.min(ax, bx), Math.min(ay, by),
              Math.max(ax, bx), Math.max(ay, by),
            ] as [number, number, number, number];
          }),
        };
      } else {
        plungeroughingRec = checked.record;
      }
    }
    // Spiral finish validation (v428spiralfinish):
    // shared record validation plus layer depths,
    // edge/setup pairing, bottom disc centres
    // mirrored; hostile stands as spiralfinish_hostile
    // so sim fails by name.
    let spiralfinishRec: SpiralFinishRecord | undefined;
    let spiralfinishHostile: string | undefined;
    if (jl.operation === "pocket" && est?.spiralfinish !== undefined) {
      const checked = validateSpiralFinishRecord(est.spiralfinish);
      if ("error" in checked) {
        spiralfinishHostile =
          `spiralfinish_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        spiralfinishHostile =
          `spiralfinish_record_missing: spiralfinish layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.depth_mm} mm — ` +
          "refusing to declare a guessed finish";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        spiralfinishHostile =
          `spiralfinish_record_missing: spiralfinish layer edge ` +
          `is ${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom disc flies only in the side-B ` +
          "flip setup and a top disc only from side A";
      } else if (side === "B" && !sheetPlan) {
        spiralfinishHostile =
          "spiralfinish_record_missing: bottom spiralfinish " +
          "layer has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        spiralfinishRec = {
          ...checked.record,
          centres_mm: checked.record.centres_mm.map(([x, y]) => {
            const [mx, my] = mirrorPoint(sheetPlan, x, y);
            return [mx, my] as [number, number];
          }),
        };
      } else {
        spiralfinishRec = checked.record;
      }
    }
    // Flatland finish validation
    // (v428flatlandfinish): shared record validation
    // plus layer depths, edge/setup pairing, bottom
    // flat rects mirrored; hostile stands as
    // flatlandfinish_hostile so sim fails by name.
    let flatlandfinishRec: FlatlandFinishRecord | undefined;
    let flatlandfinishHostile: string | undefined;
    if (jl.operation === "pocket" && est?.flatlandfinish !== undefined) {
      const checked = validateFlatlandFinishRecord(est.flatlandfinish);
      if ("error" in checked) {
        flatlandfinishHostile =
          `flatlandfinish_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        flatlandfinishHostile =
          `flatlandfinish_record_missing: flatlandfinish layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.depth_mm} mm — ` +
          "refusing to declare a guessed finish";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        flatlandfinishHostile =
          `flatlandfinish_record_missing: flatlandfinish layer edge ` +
          `is ${checked.record.edge} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom flat flies only in the side-B ` +
          "flip setup and a top flat only from side A";
      } else if (side === "B" && !sheetPlan) {
        flatlandfinishHostile =
          "flatlandfinish_record_missing: bottom flatlandfinish " +
          "layer has no ready flip datum for its sheet";
      } else if (side === "B" && sheetPlan) {
        flatlandfinishRec = {
          ...checked.record,
          flats_mm: checked.record.flats_mm.map(([x0, y0, x1, y1]) => {
            const [ax, ay] = mirrorPoint(sheetPlan, x0, y0);
            const [bx, by] = mirrorPoint(sheetPlan, x1, y1);
            return [
              Math.min(ax, bx), Math.min(ay, by),
              Math.max(ax, bx), Math.max(ay, by),
            ] as [number, number, number, number];
          }),
        };
      } else {
        flatlandfinishRec = checked.record;
      }
    }
    // Profile lead-in/out validation (v428leadinout):
    // shared record validation plus layer depths;
    // side-B deferred profile record mirrored through
    // the flip datum; hostile stands as
    // leadinout_hostile so sim fails by name.
    let leadinoutRec: LeadInOutRecord | undefined;
    let leadinoutHostile: string | undefined;
    if (jl.operation === "profile" && est?.leadinout !== undefined) {
      const checked = validateLeadInOutRecord(est.leadinout);
      if ("error" in checked) {
        leadinoutHostile =
          `leadinout_record_missing: ${checked.error}`;
      } else if (typeof (est as { perimeter_mm?: unknown })
            ?.perimeter_mm === "number" &&
          Math.abs((est as { perimeter_mm: number }).perimeter_mm -
            checked.record.perimeter_mm) > 0.05) {
        leadinoutHostile =
          `leadinout_record_missing: leadinout record perimeter ` +
          `${checked.record.perimeter_mm} mm does not match the ` +
          `layer perimeter ${(est as { perimeter_mm: number }).perimeter_mm} mm — ` +
          "refusing to declare guessed lead arcs";
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        leadinoutHostile =
          `leadinout_record_missing: leadinout layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.depth_mm} mm — ` +
          "refusing to declare guessed lead arcs";
      } else if (side === "B" && sheetPlan) {
        const rec = checked.record;
        const start = mirrorPoint(
          sheetPlan, rec.start_mm[0], rec.start_mm[1]);
        const dir = (v: [number, number]): [number, number] => {
          const q = mirrorPoint(
            sheetPlan, rec.start_mm[0] + v[0], rec.start_mm[1] + v[1]);
          const dx = q[0] - start[0];
          const dy = q[1] - start[1];
          const L = Math.hypot(dx, dy) || 1;
          return [dx / L, dy / L];
        };
        const [ax, ay] = mirrorPoint(
          sheetPlan, rec.bbox_mm[0], rec.bbox_mm[1]);
        const [bx, by] = mirrorPoint(
          sheetPlan, rec.bbox_mm[2], rec.bbox_mm[3]);
        leadinoutRec = {
          ...rec,
          start_mm: start,
          tangent_mm: dir(rec.tangent_mm),
          outward_mm: dir(rec.outward_mm),
          generic_outward_mm: dir(rec.generic_outward_mm),
          bbox_mm: [
            Math.min(ax, bx), Math.min(ay, by),
            Math.max(ax, bx), Math.max(ay, by),
          ],
        };
      } else {
        leadinoutRec = checked.record;
      }
    }
    // Onion-skin validation (v428onionskin): shared
    // record validation plus layer perimeter/depths;
    // side-B deferred profile bbox mirrored through
    // the flip datum; hostile stands as
    // onionskin_hostile so sim fails by name.
    let onionskinRec: OnionSkinRecord | undefined;
    let onionskinHostile: string | undefined;
    if (jl.operation === "profile" && est?.onionskin !== undefined) {
      const checked = validateOnionSkinRecord(est.onionskin);
      if ("error" in checked) {
        onionskinHostile =
          `onionskin_record_missing: ${checked.error}`;
      } else if (typeof (est as { perimeter_mm?: unknown })
            ?.perimeter_mm === "number" &&
          Math.abs((est as { perimeter_mm: number }).perimeter_mm -
            checked.record.perimeter_mm) > 0.05) {
        onionskinHostile =
          `onionskin_record_missing: onionskin record perimeter ` +
          `${checked.record.perimeter_mm} mm does not match the ` +
          `layer perimeter ${(est as { perimeter_mm: number }).perimeter_mm} mm — ` +
          "refusing to declare a guessed skin";
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.depth_mm) > 0.01) {
        onionskinHostile =
          `onionskin_record_missing: onionskin layer ` +
          `start/cut ${startDepth}/${cutDepth} mm do not match ` +
          `the record depth ${checked.record.depth_mm} mm — ` +
          "refusing to declare a guessed skin";
      } else if (side === "B" && sheetPlan) {
        const rec = checked.record;
        const [ax, ay] = mirrorPoint(
          sheetPlan, rec.bbox_mm[0], rec.bbox_mm[1]);
        const [bx, by] = mirrorPoint(
          sheetPlan, rec.bbox_mm[2], rec.bbox_mm[3]);
        onionskinRec = {
          ...rec,
          bbox_mm: [
            Math.min(ax, bx), Math.min(ay, by),
            Math.max(ax, bx), Math.max(ay, by),
          ],
        };
      } else {
        onionskinRec = checked.record;
      }
    }
    // Ogee validation (v428ogeeedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as ogee_hostile so the sim fails by name.
    let ogeeRec: OgeeEdgeRecord | undefined;
    let ogeeHostile: string | undefined;
    if (jl.operation === "ogee") {
      const checked = validateOgeeEdgeRecord(est?.ogee);
      if ("error" in checked) {
        ogeeHostile = `ogee_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        ogeeHostile =
          `ogee_record_missing: ogee layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed S-curve";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        ogeeHostile =
          `ogee_record_missing: ogee layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom ogee edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare an S-curve in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        ogeeHostile =
          "ogee_record_missing: bottom ogee layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        ogeeRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        ogeeRec = checked.record;
      }
    }
    // Cove validation (v428coveedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as cove_hostile so the sim fails by name.
    let coveRec: CoveEdgeRecord | undefined;
    let coveHostile: string | undefined;
    if (jl.operation === "cove") {
      const checked = validateCoveEdgeRecord(est?.cove);
      if ("error" in checked) {
        coveHostile = `cove_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        coveHostile =
          `cove_record_missing: cove layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed concave curve";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        coveHostile =
          `cove_record_missing: cove layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom cove edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare an concave curve in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        coveHostile =
          "cove_record_missing: bottom cove layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        coveRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        coveRec = checked.record;
      }
    }
    // Bead validation (v428beadedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as bead_hostile so the sim fails by name.
    let beadRec: BeadEdgeRecord | undefined;
    let beadHostile: string | undefined;
    if (jl.operation === "bead") {
      const checked = validateBeadEdgeRecord(est?.bead);
      if ("error" in checked) {
        beadHostile = `bead_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        beadHostile =
          `bead_record_missing: bead layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed bead+quirk profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        beadHostile =
          `bead_record_missing: bead layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom bead edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a bead+quirk profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        beadHostile =
          "bead_record_missing: bottom bead layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        beadRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        beadRec = checked.record;
      }
    }
    // Thumbnail validation (v428thumbnailedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as thumbnail_hostile so the sim fails by name.
    let thumbnailRec: ThumbnailEdgeRecord | undefined;
    let thumbnailHostile: string | undefined;
    if (jl.operation === "thumbnail") {
      const checked = validateThumbnailEdgeRecord(est?.thumbnail);
      if ("error" in checked) {
        thumbnailHostile = `thumbnail_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        thumbnailHostile =
          `thumbnail_record_missing: thumbnail layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed crown/shoulder/fillet profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        thumbnailHostile =
          `thumbnail_record_missing: thumbnail layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom thumbnail edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a crown/shoulder/fillet profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        thumbnailHostile =
          "thumbnail_record_missing: bottom thumbnail layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        thumbnailRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        thumbnailRec = checked.record;
      }
    }
    // Astragal validation (v428astragaledge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as astragal_hostile so the sim fails by name.
    let astragalRec: AstragalEdgeRecord | undefined;
    let astragalHostile: string | undefined;
    if (jl.operation === "astragal") {
      const checked = validateAstragalEdgeRecord(est?.astragal);
      if ("error" in checked) {
        astragalHostile = `astragal_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        astragalHostile =
          `astragal_record_missing: astragal layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed half-round/quirk profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        astragalHostile =
          `astragal_record_missing: astragal layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom astragal edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a half-round/quirk profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        astragalHostile =
          "astragal_record_missing: bottom astragal layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        astragalRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        astragalRec = checked.record;
      }
    }
    // Ovolo validation (v428ovoloedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as ovolo_hostile so the sim fails by name.
    let ovoloRec: OvoloEdgeRecord | undefined;
    let ovoloHostile: string | undefined;
    if (jl.operation === "ovolo") {
      const checked = validateOvoloEdgeRecord(est?.ovolo);
      if ("error" in checked) {
        ovoloHostile = `ovolo_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        ovoloHostile =
          `ovolo_record_missing: ovolo layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed crown/fillet profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        ovoloHostile =
          `ovolo_record_missing: ovolo layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom ovolo edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a crown/fillet profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        ovoloHostile =
          "ovolo_record_missing: bottom ovolo layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        ovoloRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        ovoloRec = checked.record;
      }
    }
    // Scotia validation (v428scotiaedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as scotia_hostile so the sim fails by name.
    let scotiaRec: ScotiaEdgeRecord | undefined;
    let scotiaHostile: string | undefined;
    if (jl.operation === "scotia") {
      const checked = validateScotiaEdgeRecord(est?.scotia);
      if ("error" in checked) {
        scotiaHostile = `scotia_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        scotiaHostile =
          `scotia_record_missing: scotia layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed scoop/fillet profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        scotiaHostile =
          `scotia_record_missing: scotia layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom scotia edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a scoop/fillet profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        scotiaHostile =
          "scotia_record_missing: bottom scotia layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        scotiaRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),

        };
      } else {
        scotiaRec = checked.record;
      }
    }
    // Cavetto validation (v428cavettoedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as cavetto_hostile so the sim fails by name.
    let cavettoRec: CavettoEdgeRecord | undefined;
    let cavettoHostile: string | undefined;
    if (jl.operation === "cavetto") {
      const checked = validateCavettoEdgeRecord(est?.cavetto);
      if ("error" in checked) {
        cavettoHostile = `cavetto_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        cavettoHostile =
          `cavetto_record_missing: cavetto layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed arc/fillet/ledge profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        cavettoHostile =
          `cavetto_record_missing: cavetto layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom cavetto edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a arc/fillet/ledge profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        cavettoHostile =
          "cavetto_record_missing: bottom cavetto layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        cavettoRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          ...(checked.record.miters ? {
            miters: checked.record.miters.map((m) => {
              const pStartM = mirrorPoint(
                sheetPlan, m.partner_start_mm[0], m.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                m.partner_start_mm[0] + m.partner_normal_mm[0],
                m.partner_start_mm[1] + m.partner_normal_mm[1]);
              return {
                ...m,
                corner_mm: mirrorPoint(
                  sheetPlan, m.corner_mm[0], m.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, m.seam_end_mm[0], m.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan, m.partner_end_mm[0], m.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        cavettoRec = checked.record;
      }
    }
    // Tonguegroove validation (v428tonguegrooveedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as tonguegroove_hostile so the sim fails by name.
    let tonguegrooveRec: TonguegrooveEdgeRecord | undefined;
    let tonguegrooveHostile: string | undefined;
    if (jl.operation === "tonguegroove") {
      const checked = validateTonguegrooveEdgeRecord(est?.tonguegroove);
      if ("error" in checked) {
        tonguegrooveHostile = `tonguegroove_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        tonguegrooveHostile =
          `tonguegroove_record_missing: tonguegroove layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed tongue/groove joint profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        tonguegrooveHostile =
          `tonguegroove_record_missing: tonguegroove layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom tongue/groove edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a tongue/groove joint profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        tonguegrooveHostile =
          "tonguegroove_record_missing: bottom tongue/groove layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        tonguegrooveRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          // Corner records mirror with the span
          // (v428tonguegroovecorner).
          ...(checked.record.corners ? {
            corners: checked.record.corners.map((c) => {
              const pStartM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0], c.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0] + c.partner_normal_mm[0],
                c.partner_start_mm[1] + c.partner_normal_mm[1]);
              return {
                ...c,
                corner_mm: mirrorPoint(
                  sheetPlan, c.corner_mm[0], c.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, c.seam_end_mm[0], c.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan,
                  c.partner_end_mm[0], c.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        tonguegrooveRec = checked.record;
      }
    }
    // Fingerjoint validation (v428fingerjointedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as fingerjoint_hostile so the sim fails by name.
    let fingerjointRec: FingerjointEdgeRecord | undefined;
    let fingerjointHostile: string | undefined;
    if (jl.operation === "fingerjoint") {
      const checked = validateFingerjointEdgeRecord(est?.fingerjoint);
      if ("error" in checked) {
        fingerjointHostile = `fingerjoint_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        fingerjointHostile =
          `fingerjoint_record_missing: fingerjoint layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed pins/sockets joint profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        fingerjointHostile =
          `fingerjoint_record_missing: fingerjoint layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom pins/sockets edge flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a pins/sockets joint profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        fingerjointHostile =
          "fingerjoint_record_missing: bottom pins/sockets layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        fingerjointRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          // Corner records mirror with the span
          // (v428fingerjointcorner).
          ...(checked.record.corners ? {
            corners: checked.record.corners.map((c) => {
              const pStartM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0], c.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0] + c.partner_normal_mm[0],
                c.partner_start_mm[1] + c.partner_normal_mm[1]);
              return {
                ...c,
                corner_mm: mirrorPoint(
                  sheetPlan, c.corner_mm[0], c.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, c.seam_end_mm[0], c.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan,
                  c.partner_end_mm[0], c.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        fingerjointRec = checked.record;
      }
    }
    // Halflap validation (v428halflapedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as halflap_hostile so the sim fails by name.
    let halflapRec: HalflapEdgeRecord | undefined;
    let halflapHostile: string | undefined;
    if (jl.operation === "halflap") {
      const checked = validateHalflapEdgeRecord(est?.halflap);
      if ("error" in checked) {
        halflapHostile = `halflap_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        halflapHostile =
          `halflap_record_missing: halflap layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed half-lap joint profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        halflapHostile =
          `halflap_record_missing: halflap layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom upper lap flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a half-lap joint profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        halflapHostile =
          "halflap_record_missing: bottom upper lap layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        halflapRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          // Corner records mirror with the span
          // (v428halflapcorner).
          ...(checked.record.corners ? {
            corners: checked.record.corners.map((c) => {
              const pStartM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0], c.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0] + c.partner_normal_mm[0],
                c.partner_start_mm[1] + c.partner_normal_mm[1]);
              return {
                ...c,
                corner_mm: mirrorPoint(
                  sheetPlan, c.corner_mm[0], c.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, c.seam_end_mm[0], c.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan,
                  c.partner_end_mm[0], c.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        halflapRec = checked.record;
      }
    }
    // Rabbet validation (v428rabbetedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as rabbet_hostile so the sim fails by name.
    let rabbetRec: RabbetEdgeRecord | undefined;
    let rabbetHostile: string | undefined;
    if (jl.operation === "rabbet") {
      const checked = validateRabbetEdgeRecord(est?.rabbet);
      if ("error" in checked) {
        rabbetHostile = `rabbet_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        rabbetHostile =
          `rabbet_record_missing: rabbet layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed rabbet joint profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        rabbetHostile =
          `rabbet_record_missing: rabbet layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom bottom rabbet flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a rabbet joint profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        rabbetHostile =
          "rabbet_record_missing: bottom bottom rabbet layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        rabbetRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
        };
      } else {
        rabbetRec = checked.record;
      }
    }
    // Bridle validation (v428bridleedge): same form as
    // fluting above — shared record validation plus
    // layer depths, edge/setup pairing, bottom record
    // mirrored into the flipped frame; hostile stands
    // as bridle_hostile so the sim fails by name.
    let bridleRec: BridleEdgeRecord | undefined;
    let bridleHostile: string | undefined;
    if (jl.operation === "bridle") {
      const checked = validateBridleEdgeRecord(est?.bridle);
      if ("error" in checked) {
        bridleHostile = `bridle_record_missing: ${checked.error}`;
      } else if (Math.abs(startDepth) > 0.01 ||
          Math.abs(cutDepth - checked.record.height_mm) > 0.01) {
        bridleHostile =
          `bridle_record_missing: bridle layer start/cut depth ` +
          `${startDepth}/${cutDepth} mm do not match the record ` +
          `profile height ${checked.record.height_mm} mm — refusing to ` +
          "declare a guessed bridle joint profile";
      } else if ((checked.record.edge === "bottom") !== (side === "B")) {
        bridleHostile =
          `bridle_record_missing: bridle layer edge is ` +
          `${checked.record.edge ?? "top"} but it is dispositioned side ` +
          `${side ?? "A"} — a bottom bridle segment flies only in the ` +
          "side-B flip setup and a top edge only from side A; " +
          "refusing to declare a bridle joint profile in the wrong setup";
      } else if (side === "B" && !sheetPlan) {
        bridleHostile =
          "bridle_record_missing: bottom bridle segment layer has no ready " +
          "flip datum for its sheet — the mirrored side-B frame " +
          "cannot register";
      } else if (side === "B" && sheetPlan) {
        const startM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0],
          checked.record.start_mm[1],
        );
        const tipM = mirrorPoint(
          sheetPlan,
          checked.record.start_mm[0] + checked.record.normal_mm[0],
          checked.record.start_mm[1] + checked.record.normal_mm[1],
        );
        bridleRec = {
          ...checked.record,
          start_mm: startM,
          end_mm: mirrorPoint(
            sheetPlan,
            checked.record.end_mm[0],
            checked.record.end_mm[1],
          ),
          normal_mm: [tipM[0] - startM[0], tipM[1] - startM[1]],
          // Corner records mirror with the span
          // (v428bridlecorner).
          ...(checked.record.corners ? {
            corners: checked.record.corners.map((c) => {
              const pStartM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0], c.partner_start_mm[1]);
              const pTipM = mirrorPoint(
                sheetPlan,
                c.partner_start_mm[0] + c.partner_normal_mm[0],
                c.partner_start_mm[1] + c.partner_normal_mm[1]);
              return {
                ...c,
                corner_mm: mirrorPoint(
                  sheetPlan, c.corner_mm[0], c.corner_mm[1]),
                seam_end_mm: mirrorPoint(
                  sheetPlan, c.seam_end_mm[0], c.seam_end_mm[1]),
                partner_start_mm: pStartM,
                partner_end_mm: mirrorPoint(
                  sheetPlan,
                  c.partner_end_mm[0], c.partner_end_mm[1]),
                partner_normal_mm: [
                  pTipM[0] - pStartM[0], pTipM[1] - pStartM[1],
                ] as [number, number],
              };
            }),
          } : {}),
        };
      } else {
        bridleRec = checked.record;
      }
    }
    outLayers.push({
      layer: name,
      operation: typeof jl.operation === "string" ? jl.operation : null,
      part: (jl.part ? String(jl.part) : null),
      z_top_mm: zTop,
      z_bottom_mm: floorZ,
      loops: cutLoops,
      floor_fillet_radius_mm: rc,
      ...(side ? { side } : {}),
      ...(inlayRole ? { inlay_role: inlayRole } : {}),
      ...(inlayPlug ? { inlay_plug: true } : {}),
      ...(chamferRec ? { chamfer: chamferRec } : {}),
      ...(countersinkRec ? { countersink: countersinkRec } : {}),
      ...(roundoverRec ? { roundover: roundoverRec } : {}),
      ...(dogboneRec ? { dogbone: dogboneRec } : {}),
      ...(dogboneHostile ? { dogbone_hostile: dogboneHostile } : {}),
      ...(threadRec ? { thread_milling: threadRec } : {}),
      ...(engravingRec ? { engraving: engravingRec } : {}),
      ...(engravingHostile ? { engraving_hostile: engravingHostile } : {}),
      ...(keyholeRec ? { keyhole: keyholeRec } : {}),
      ...(keyholeHostile ? { keyhole_hostile: keyholeHostile } : {}),
      ...(tslotRec ? { tslot: tslotRec } : {}),
      ...(tslotHostile ? { tslot_hostile: tslotHostile } : {}),
      ...(dovetailRec ? { dovetail: dovetailRec } : {}),
      ...(dovetailHostile ? { dovetail_hostile: dovetailHostile } : {}),
      ...(flutingRec ? { fluting: flutingRec } : {}),
      ...(flutingHostile ? { fluting_hostile: flutingHostile } : {}),
      ...(dadoRec ? { dado: dadoRec } : {}),
      ...(dadoHostile ? { dado_hostile: dadoHostile } : {}),
      ...(mortiseRec ? { mortise: mortiseRec } : {}),
      ...(mortiseHostile ? { mortise_hostile: mortiseHostile } : {}),
      ...(tenonRec ? { tenon: tenonRec } : {}),
      ...(tenonHostile ? { tenon_hostile: tenonHostile } : {}),
      ...(biscuitRec ? { biscuit: biscuitRec } : {}),
      ...(biscuitHostile ? { biscuit_hostile: biscuitHostile } : {}),
      ...(pocketScrewRec ? { pocketscrew: pocketScrewRec } : {}),
      ...(pocketScrewHostile ? { pocketscrew_hostile: pocketScrewHostile } : {}),
      ...(hingecupRec ? { hingecup: hingecupRec } : {}),
      ...(hingecupHostile ? { hingecup_hostile: hingecupHostile } : {}),
      ...(camlockRec ? { camlock: camlockRec } : {}),
      ...(camlockHostile ? { camlock_hostile: camlockHostile } : {}),
      ...(shelfpinRec ? { shelfpin: shelfpinRec } : {}),
      ...(shelfpinHostile ? { shelfpin_hostile: shelfpinHostile } : {}),
      ...(foldvgrooveRec ? { foldvgroove: foldvgrooveRec } : {}),
      ...(foldvgrooveHostile ? { foldvgroove_hostile: foldvgrooveHostile } : {}),
      ...(ventslotRec ? { ventslot: ventslotRec } : {}),
      ...(ventslotHostile ? { ventslot_hostile: ventslotHostile } : {}),
      ...(orringgrooveRec ? { orringgroove: orringgrooveRec } : {}),
      ...(orringgrooveHostile ? { orringgroove_hostile: orringgrooveHostile } : {}),
      ...(kerfbendRec ? { kerfbend: kerfbendRec } : {}),
      ...(kerfbendHostile ? { kerfbend_hostile: kerfbendHostile } : {}),
      ...(commonlineRec ? { commonline: commonlineRec } : {}),
      ...(commonlineHostile ? { commonline_hostile: commonlineHostile } : {}),
      ...(penciltraceRec ? { penciltrace: penciltraceRec } : {}),
      ...(penciltraceHostile ? { penciltrace_hostile: penciltraceHostile } : {}),
      ...(waterlineRec ? { waterline: waterlineRec } : {}),
      ...(waterlineHostile ? { waterline_hostile: waterlineHostile } : {}),
      ...(flowlineRec ? { flowline: flowlineRec } : {}),
      ...(flowlineHostile ? { flowline_hostile: flowlineHostile } : {}),
      ...(peckdrillRec ? { peckdrill: peckdrillRec } : {}),
      ...(peckdrillHostile ? { peckdrill_hostile: peckdrillHostile } : {}),
      ...(spotdrillRec ? { spotdrill: spotdrillRec } : {}),
      ...(spotdrillHostile ? { spotdrill_hostile: spotdrillHostile } : {}),
      ...(reamerfinishRec ? { reamerfinish: reamerfinishRec } : {}),
      ...(reamerfinishHostile ? { reamerfinish_hostile: reamerfinishHostile } : {}),
      ...(rigidtappingRec ? { rigidtapping: rigidtappingRec } : {}),
      ...(rigidtappingHostile ? { rigidtapping_hostile: rigidtappingHostile } : {}),
      ...(helicalboreRec ? { helicalbore: helicalboreRec } : {}),
      ...(helicalboreHostile ? { helicalbore_hostile: helicalboreHostile } : {}),
      ...(trochoidalslotRec ? { trochoidalslot: trochoidalslotRec } : {}),
      ...(trochoidalslotHostile ? { trochoidalslot_hostile: trochoidalslotHostile } : {}),
      ...(rampentryRec ? { rampentry: rampentryRec } : {}),
      ...(rampentryHostile ? { rampentry_hostile: rampentryHostile } : {}),
      ...(plungeroughingRec ? { plungeroughing: plungeroughingRec } : {}),
      ...(plungeroughingHostile ? { plungeroughing_hostile: plungeroughingHostile } : {}),
      ...(spiralfinishRec ? { spiralfinish: spiralfinishRec } : {}),
      ...(spiralfinishHostile ? { spiralfinish_hostile: spiralfinishHostile } : {}),
      ...(flatlandfinishRec ? { flatlandfinish: flatlandfinishRec } : {}),
      ...(flatlandfinishHostile ? { flatlandfinish_hostile: flatlandfinishHostile } : {}),
      ...(leadinoutRec ? { leadinout: leadinoutRec } : {}),
      ...(leadinoutHostile ? { leadinout_hostile: leadinoutHostile } : {}),
      ...(onionskinRec ? { onionskin: onionskinRec } : {}),
      ...(onionskinHostile ? { onionskin_hostile: onionskinHostile } : {}),
      ...(ogeeRec ? { ogee: ogeeRec } : {}),
      ...(ogeeHostile ? { ogee_hostile: ogeeHostile } : {}),
      ...(coveRec ? { cove: coveRec } : {}),
      ...(coveHostile ? { cove_hostile: coveHostile } : {}),
      ...(beadRec ? { bead: beadRec } : {}),
      ...(beadHostile ? { bead_hostile: beadHostile } : {}),
      ...(thumbnailRec ? { thumbnail: thumbnailRec } : {}),
      ...(thumbnailHostile ? { thumbnail_hostile: thumbnailHostile } : {}),
      ...(astragalRec ? { astragal: astragalRec } : {}),
      ...(astragalHostile ? { astragal_hostile: astragalHostile } : {}),
      ...(ovoloRec ? { ovolo: ovoloRec } : {}),
      ...(ovoloHostile ? { ovolo_hostile: ovoloHostile } : {}),
      ...(scotiaRec ? { scotia: scotiaRec } : {}),
      ...(scotiaHostile ? { scotia_hostile: scotiaHostile } : {}),
      ...(cavettoRec ? { cavetto: cavettoRec } : {}),
      ...(cavettoHostile ? { cavetto_hostile: cavettoHostile } : {}),
      ...(tonguegrooveRec ? { tonguegroove: tonguegrooveRec } : {}),
      ...(tonguegrooveHostile ? { tonguegroove_hostile: tonguegrooveHostile } : {}),
      ...(fingerjointRec ? { fingerjoint: fingerjointRec } : {}),
      ...(fingerjointHostile ? { fingerjoint_hostile: fingerjointHostile } : {}),
      ...(halflapRec ? { halflap: halflapRec } : {}),
      ...(halflapHostile ? { halflap_hostile: halflapHostile } : {}),
      ...(rabbetRec ? { rabbet: rabbetRec } : {}),
      ...(rabbetHostile ? { rabbet_hostile: rabbetHostile } : {}),
      ...(bridleRec ? { bridle: bridleRec } : {}),
      ...(bridleHostile ? { bridle_hostile: bridleHostile } : {}),
      ...(surface !== undefined ? { surface } : {}),
    });
  }
  // Ogee miter pairing (v428ogeemitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "ogee" || !l.ogee) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = ogeeMiterPairingProblem(
        group.map((l) => l.ogee!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.ogee?.miters?.length &&
            !group.some((o) => o.ogee?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.ogee!.start_mm[0],
                m.partner_start_mm[1] - l.ogee!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.ogee!.end_mm[0],
                m.partner_start_mm[1] - l.ogee!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.ogee_hostile = `ogee_miter_unpaired: ${problem}`;
        delete l.ogee;
      }
    }
  }
  // Cove miter pairing (v428covemitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "cove" || !l.cove) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = coveMiterPairingProblem(
        group.map((l) => l.cove!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.cove?.miters?.length &&
            !group.some((o) => o.cove?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.cove!.start_mm[0],
                m.partner_start_mm[1] - l.cove!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.cove!.end_mm[0],
                m.partner_start_mm[1] - l.cove!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.cove_hostile = `cove_miter_unpaired: ${problem}`;
        delete l.cove;
      }
    }
  }
  // Bead miter pairing (v428beadmitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "bead" || !l.bead) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = beadMiterPairingProblem(
        group.map((l) => l.bead!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.bead?.miters?.length &&
            !group.some((o) => o.bead?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.bead!.start_mm[0],
                m.partner_start_mm[1] - l.bead!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.bead!.end_mm[0],
                m.partner_start_mm[1] - l.bead!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.bead_hostile = `bead_miter_unpaired: ${problem}`;
        delete l.bead;
      }
    }
  }
  // Thumbnail miter pairing (v428thumbnailmitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "thumbnail" || !l.thumbnail) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = thumbnailMiterPairingProblem(
        group.map((l) => l.thumbnail!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.thumbnail?.miters?.length &&
            !group.some((o) => o.thumbnail?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.thumbnail!.start_mm[0],
                m.partner_start_mm[1] - l.thumbnail!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.thumbnail!.end_mm[0],
                m.partner_start_mm[1] - l.thumbnail!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.thumbnail_hostile = `thumbnail_miter_unpaired: ${problem}`;
        delete l.thumbnail;
      }
    }
  }
  // Astragal miter pairing (v428astragalmitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "astragal" || !l.astragal) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = astragalMiterPairingProblem(
        group.map((l) => l.astragal!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.astragal?.miters?.length &&
            !group.some((o) => o.astragal?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.astragal!.start_mm[0],
                m.partner_start_mm[1] - l.astragal!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.astragal!.end_mm[0],
                m.partner_start_mm[1] - l.astragal!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.astragal_hostile = `astragal_miter_unpaired: ${problem}`;
        delete l.astragal;
      }
    }
  }
  // Ovolo miter pairing (v428ovolomitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "ovolo" || !l.ovolo) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = ovoloMiterPairingProblem(
        group.map((l) => l.ovolo!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.ovolo?.miters?.length &&
            !group.some((o) => o.ovolo?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.ovolo!.start_mm[0],
                m.partner_start_mm[1] - l.ovolo!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.ovolo!.end_mm[0],
                m.partner_start_mm[1] - l.ovolo!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.ovolo_hostile = `ovolo_miter_unpaired: ${problem}`;
        delete l.ovolo;
      }
    }
  }
  // Scotia miter pairing (v428scotiamitercorner): a miter
  // record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "scotia" || !l.scotia) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = scotiaMiterPairingProblem(
        group.map((l) => l.scotia!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.scotia?.miters?.length &&
            !group.some((o) => o.scotia?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.scotia!.start_mm[0],
                m.partner_start_mm[1] - l.scotia!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.scotia!.end_mm[0],
                m.partner_start_mm[1] - l.scotia!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.scotia_hostile = `scotia_miter_unpaired: ${problem}`;
        delete l.scotia;
      }
    }
  }
  // Cavetto miter pairing (v428cavettomitercorner): a
  // miter record whose partner is missing/asymmetric/
  // mismatched is hostile in the sim — the pair
  // declares together or not at all, never a guessed
  // one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "cavetto" || !l.cavetto) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = cavettoMiterPairingProblem(
        group.map((l) => l.cavetto!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.cavetto?.miters?.length &&
            !group.some((o) => o.cavetto?.miters?.some((m) =>
              Math.hypot(
                m.partner_start_mm[0] - l.cavetto!.start_mm[0],
                m.partner_start_mm[1] - l.cavetto!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                m.partner_start_mm[0] - l.cavetto!.end_mm[0],
                m.partner_start_mm[1] - l.cavetto!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.cavetto_hostile = `cavetto_miter_unpaired: ${problem}`;
        delete l.cavetto;
      }
    }
  }
  // Tonguegroove corner pairing
  // (v428tonguegroovecorner): a corner record whose
  // partner is missing/asymmetric/mismatched is
  // hostile in the sim — the pair declares together
  // or not at all, never a guessed one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "tonguegroove" || !l.tonguegroove) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = tonguegrooveCornerPairingProblem(
        group.map((l) => l.tonguegroove!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.tonguegroove?.corners?.length &&
            !group.some((o) => o.tonguegroove?.corners?.some((c) =>
              Math.hypot(
                c.partner_start_mm[0] - l.tonguegroove!.start_mm[0],
                c.partner_start_mm[1] - l.tonguegroove!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                c.partner_start_mm[0] - l.tonguegroove!.end_mm[0],
                c.partner_start_mm[1] - l.tonguegroove!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.tonguegroove_hostile =
          `tonguegroove_corner_unpaired: ${problem}`;
        delete l.tonguegroove;
      }
    }
  }
  // Fingerjoint corner pairing
  // (v428fingerjointcorner): a corner record whose
  // partner is missing/asymmetric/mismatched is
  // hostile in the sim — the pair declares together
  // or not at all, never a guessed one-sided corner.
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "fingerjoint" || !l.fingerjoint) continue;
      const key = `${l.part ?? ""}|${l.side ?? "A"}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = fingerjointCornerPairingProblem(
        group.map((l) => l.fingerjoint!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.fingerjoint?.corners?.length &&
            !group.some((o) => o.fingerjoint?.corners?.some((c) =>
              Math.hypot(
                c.partner_start_mm[0] - l.fingerjoint!.start_mm[0],
                c.partner_start_mm[1] - l.fingerjoint!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                c.partner_start_mm[0] - l.fingerjoint!.end_mm[0],
                c.partner_start_mm[1] - l.fingerjoint!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.fingerjoint_hostile =
          `fingerjoint_corner_unpaired: ${problem}`;
        delete l.fingerjoint;
      }
    }
  }
  // Halflap corner pairing
  // (v428halflapcorner): a corner record whose
  // partner is missing/asymmetric/mismatched is
  // hostile in the sim — the pair declares together
  // or not at all, never a guessed one-sided corner.
  // Grouped by part alone: a mixed lower+upper
  // corner spans setups (lower side A, upper
  // mirrored side B, partner matched by signature).
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "halflap" || !l.halflap) continue;
      const key = `${l.part ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = halflapCornerPairingProblem(
        group.map((l) => l.halflap!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.halflap?.corners?.length &&
            !group.some((o) => o.halflap?.corners?.some((c) =>
              Math.hypot(
                c.partner_start_mm[0] - l.halflap!.start_mm[0],
                c.partner_start_mm[1] - l.halflap!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                c.partner_start_mm[0] - l.halflap!.end_mm[0],
                c.partner_start_mm[1] - l.halflap!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.halflap_hostile =
          `halflap_corner_unpaired: ${problem}`;
        delete l.halflap;
      }
    }
  }
  // Bridle corner pairing
  // (v428bridlecorner): a corner record whose
  // partner is missing/asymmetric/mismatched is
  // hostile in the sim — the pair declares together
  // or not at all, never a guessed one-sided corner.
  // Grouped by part alone: a mixed-face
  // corner spans setups (top side A, bottom
  // mirrored side B, partner matched by signature).
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "bridle" || !l.bridle) continue;
      const key = `${l.part ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = bridleCornerPairingProblem(
        group.map((l) => l.bridle!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.bridle?.corners?.length &&
            !group.some((o) => o.bridle?.corners?.some((c) =>
              Math.hypot(
                c.partner_start_mm[0] - l.bridle!.start_mm[0],
                c.partner_start_mm[1] - l.bridle!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                c.partner_start_mm[0] - l.bridle!.end_mm[0],
                c.partner_start_mm[1] - l.bridle!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.bridle_hostile =
          `bridle_corner_unpaired: ${problem}`;
        delete l.bridle;
      }
    }
  }
  // Rabbet corner pairing
  // (v428rabbetcorner): a corner record whose
  // partner is missing/asymmetric/mismatched is
  // hostile in the sim — the pair declares together
  // or not at all, never a guessed one-sided corner.
  // Grouped by part alone: a mixed top+bottom
  // corner spans setups (top side A, bottom
  // mirrored side B, partner matched by signature).
  {
    const groups = new Map<string, typeof outLayers>();
    for (const l of outLayers) {
      if (l.operation !== "rabbet" || !l.rabbet) continue;
      const key = `${l.part ?? ""}`;
      groups.set(key, [...(groups.get(key) ?? []), l]);
    }
    for (const group of groups.values()) {
      const problem = rabbetCornerPairingProblem(
        group.map((l) => l.rabbet!));
      if (!problem) continue;
      for (const l of group) {
        if (!l.rabbet?.corners?.length &&
            !group.some((o) => o.rabbet?.corners?.some((c) =>
              Math.hypot(
                c.partner_start_mm[0] - l.rabbet!.start_mm[0],
                c.partner_start_mm[1] - l.rabbet!.start_mm[1]) <= 0.05 ||
              Math.hypot(
                c.partner_start_mm[0] - l.rabbet!.end_mm[0],
                c.partner_start_mm[1] - l.rabbet!.end_mm[1]) <= 0.05))) {
          continue;
        }
        l.rabbet_hostile =
          `rabbet_corner_unpaired: ${problem}`;
        delete l.rabbet;
      }
    }
  }
  return {
    job,
    job_id: typeof job.job_id === "string" ? job.job_id : basename(jobDir),
    dxf: dxfName,
    layers: outLayers,
    bounds: {
      x_min: r3(xMin), x_max: r3(xMax), y_min: r3(yMin), y_max: r3(yMax),
      z_min: r3(zMin), z_max: r3(zMax),
    },
  };
}

// ---------------------------------------------------------------- main
/** Load a job's geometry (DXF loops per layer), in-process.
 * Returns the CLI envelope: {ok:true, job_id, dxf, layers,
 * bounds} on success, the {ok:false, error, message} envelope
 * on a named failure or an internal error. main() prints it;
 * the CLI calls it directly. */
export function geometryEnvelope(jobDir: string): Record<string, unknown> {
  try {
    const loaded = loadJobGeometry(jobDir);
    const outLayers = loaded.layers.map((l) => ({
      layer: l.layer,
      operation: l.operation,
      part: l.part,
      z_top_mm: l.z_top_mm,
      z_bottom_mm: l.z_bottom_mm,
      loops: l.loops.map((loop) => {
        const pts = loopPoints(loop);
        const points = pts.map((p) => [r3(p.x), r3(p.y)]);
        return { closed: loop.closed, points, area_mm2: r3(Math.abs(areaOf(pts))) };
      }),
      loop_count: l.loops.length,
    }));
    return {
      ok: true,
      job_id: loaded.job_id,
      dxf: loaded.dxf,
      layers: outLayers,
      bounds: loaded.bounds,
    };
  } catch (e) {
    if (isNamed(e)) {
      return { ok: false, error: e.code, message: e.message };
    }
    const err = e as Error;
    return { ok: false, error: "internal_error", message: `${err?.name ?? "Error"}: ${err?.message ?? String(e)}` };
  }
}

export function main(): void {
  const argv = process.argv.slice(2);
  const jobDirArg = argv.find((a: string) => !a.startsWith("-"));
  if (!jobDirArg) {
    console.log(JSON.stringify({ ok: false, error: "usage_error", message: "usage: bun ts/geometry.ts <job-dir>" }));
    process.exit(1);
  }
  const body = geometryEnvelope(jobDirArg);
  console.log(JSON.stringify(body));
  process.exit(body.ok === true ? 0 : body.error === "internal_error" ? 2 : 1);
}

if (import.meta.main) main();
