// The config model — one definition for the home libraries, the
// --config file, and the resolved (effective) config (V4_SCOPE.md
// §3.2). The validation rules live in mldxf_config.py; V4.7 ports
// them with the rules intact. This file is the shape those rules
// validate — the types, not the validators.
import type { CutDirection } from "./job.ts";
export type { CutDirection };
//
// Precedence (verified, docs-v3/z_zero.md): the --config file's
// values win over home preferences.json, which wins over code
// defaults. A --config naming a missing file is a hard error
// (config_file_not_found), never silent defaults. preferences.json
// is recorded for provenance only — no pipeline code reads it
// except the z_zero fallback.

import type { FluteDirection } from "./tools.ts";
import type { HolderDims, ToolCrib, ToolOverride } from "./tool_crib.ts";
import type { ChiploadOverrides, MachineLimits, MaterialClass } from "./feeds_speeds.ts";

/** How a clamp holds the sheet (V3.16 contact-balance model).
 * top_down = hold-down at a point + lateral resistance via
 * friction (mu x hold-down); edge_push = push-only lateral force
 * on exactly one edge at its contact, never a pull; pin = two-way
 * lateral constraint at a point, no hold-down. Defined here
 * (clamps are config) and reused by the job's placed clamps. */
export type ClampContactType = "top_down" | "edge_push" | "pin";

/** Where the work origin sits in Z. "top" is Brandon's workflow:
 * zero XY on the corner, Z probe on top of the workpiece to touch
 * off tool length. Default "top". Recorded in
 * config_snapshot.z_zero / z_zero_source — NOT a top-level job
 * field (the job file carries no top-level z_zero). */
export type ZZero = "top" | "bottom";

/** The sheet's grain direction (V4.21a): the axis the grain
 * runs along — "x" is the sheet's X axis, "y" its Y axis.
 * User-supplied per sheet (sheet length = grain direction
 * for a plywood top ply); there is no default and no home
 * fallback — a sheet with no recorded grain is just a sheet
 * with no grain. Recorded on the job (job.grain_direction,
 * config_snapshot.grain_direction) so the orient search (b)
 * can score against it later; feeds/speeds do not model
 * grain, and knots and figure are invisible. */
export type GrainDirection = "x" | "y";

/** Per-part grain constraint (v428grainconstraint, NEa):
 * config part_grain maps a part pattern (exact label, exact
 * part name, trailing-* prefix glob, or "*" for every part)
 * to the sheet axis that part's grain must run along in its
 * oriented (pre-pack) frame — "x" | "y" — or "none" to
 * exempt a part a wider pattern caught. A constrained part
 * packs at rotation 0 only, never rotated 90 cross-grain.
 * Per job in the --config file, like grain_direction; no
 * home fallback, absent = unconstrained byte-identical. */
export type PartGrain = GrainDirection | "none";

/** V-carve inlay pair parameters (v428inlaypair, VCb): the
 * opt-in male/female pairing for a detected v-carve feature.
 * glue_gap_mm insets the mirrored plug outline from the
 * pocket opening; start_depth_mm is the male layer's start
 * depth (the plug seats proud by start_depth_mm -
 * glue_gap_mm/tan(wall angle), sanded flush after glue-up);
 * plug_stock_mm is the separate plug stock's thickness and
 * must exceed the pocket depth so backing remains. All
 * three are named by the human/agent — never defaulted. */
export interface InlayPairConfig {
  glue_gap_mm: number;
  start_depth_mm: number;
  plug_stock_mm: number;
}

/** Modeled edge chamfer fly (v428chamferdetect): opt-in
 * only — absent/false = the prior classification
 * byte-identical (chamfer in the post-processing plan).
 * fly=true asks the classifier to detect a straight
 * top-edge chamfer and fly it with a V-bit whose included
 * angle matches the measured chamfer within
 * angle_tolerance_deg (default 2). The bit is NEVER
 * invented: name it here (vbit_angle_deg + vbit_dia_mm,
 * together) or record it in the tool crib; with neither,
 * the chamfer is named chamfer_not_flown and stays post
 * work. */
export interface ChamferFlyConfig {
  fly: boolean;
  vbit_angle_deg?: number;
  vbit_dia_mm?: number;
  angle_tolerance_deg?: number;
}

/** Modeled hole countersink fly (v428countersinkfly):
 * sibling of chamfer with the same shape and the same
 * V-bit selection rule — opt-in only, absent/false =
 * prior classification byte-identical (countersink in
 * the drill-press post-processing plan). fly=true asks
 * the classifier to measure each modeled cone against
 * its coaxial hole and fly it with a matching config/
 * crib V-bit; with neither, countersink_not_flown. */
export type CountersinkFlyConfig = ChamferFlyConfig;

/** Modeled top outer-edge fillet/roundover fly
 * (v428roundoverfly): opt-in only — absent/false = the
 * prior classification byte-identical (roundover in the
 * router-table post-processing plan). fly=true asks the
 * classifier to measure a uniform top outer-edge fillet
 * and fly it as ball-nose contour passes on the arc
 * centre locus. The ball is NEVER invented: name it
 * here (ball_dia_mm) or record a ball-nose in the tool
 * crib; with neither, roundover_not_flown. scallop_mm
 * names the cusp target the pass count is priced from
 * (default 0.01, the finish scallop);
 * radius_tolerance_mm names the uniformity tolerance
 * across the fillet faces (default 0.05). A V-bit is
 * never substituted for a radius. */
export interface RoundoverFlyConfig {
  fly: boolean;
  ball_dia_mm?: number;
  scallop_mm?: number;
  radius_tolerance_mm?: number;
  /** Recorded radius/roundover form bit
   * (v428radiusbitroute): form radius + MAJOR diameter,
   * named together or neither (a half-named bit invents
   * tool data); dia must exceed 2*radius. When the bit
   * radius matches the measured roundover within
   * radius_tolerance_mm the single-pass form route is
   * priced against the ball-nose scallop route and the
   * faster/cleaner chosen and named; a crib radius-bit
   * is the other recorded source. */
  radius_bit_radius_mm?: number;
  radius_bit_dia_mm?: number;
  /** Explicit route preference: honoured and named
   * when that route is available; unavailable falls
   * back to the other route, decomposed. Absent =
   * priced choice. */
  prefer?: "radius-bit" | "ball-nose";
}

/** Dogbone/T-bone inside-corner relief
 * (v428dogbonerelief): opt-in only — absent/false = prior
 * classification/plan byte-identical (the round tool's
 * corner radius stands, unnamed). fly=true asks the
 * classifier to measure sharp inside corners and the
 * planner to fly a relief disc (diameter = the planned
 * clearing/profile tool, never invented tool data) at
 * each corner so a square mating corner seats. style
 * "auto" (default) flies dogbone, falling back to T-bone
 * where dogbone clearance fails; an explicit style that
 * cannot clear is refused by name, never silently
 * switched. max_overcut_mm caps the relief overcut past
 * either wall plane; a corner whose every style exceeds
 * it is refused by name. */
export interface DogboneReliefConfig {
  fly: boolean;
  style?: "auto" | "dogbone" | "t-bone";
  max_overcut_mm?: number;
}

/** Internal thread milling (v428threadmilling):
 * opt-in only — absent/false = prior classification
 * byte-identical (the drilled hole stands, threading
 * unnamed hand-tap work). fly=true with a named metric
 * thread (e.g. "M6x1.0" — pitch always named, never a
 * guessed coarse pitch) asks the classifier to census
 * holes matching the tap-drill diameter and fly a
 * helical thread-mill pass. The thread mill is NEVER
 * invented: name it here (tool_dia_mm + tool_pitch_mm
 * + tool_reach_mm together) or record a thread-mill in
 * the tool crib; with neither, thread_milling_not_flown.
 * thread_depth_mm names the full thread depth (absent =
 * through depth less one pitch, reversal at the far
 * face, or blind depth less 1.5 pitches);
 * hole_tolerance_mm names how far the
 * drilled hole may sit from the tap-drill diameter
 * (default 0.15). */
export interface ThreadMillingConfig {
  fly: boolean;
  thread: string;
  tool_dia_mm?: number;
  tool_pitch_mm?: number;
  tool_reach_mm?: number;
  thread_depth_mm?: number;
  hole_tolerance_mm?: number;
}

/** Modeled engraving groove fly (v428engraving):
 * opt-in only — absent/false = prior classification
 * byte-identical (groove strokes read as through-cut /
 * shallow pocket / post-process chamfer or fillet).
 * fly=true asks the classifier to measure shallow
 * narrow groove strokes (V / U-round / U-flat) from
 * the solid and fly their centrelines at measured
 * depth with a recorded tool matching the profile:
 * a V-bit named here (vbit_angle_deg + vbit_dia_mm,
 * together) or in the tool crib for V grooves, a
 * ball_dia_mm (or crib ball-nose) equal to the groove
 * width for U-round, an endmill_dia_mm (or crib
 * endmill) no wider than the groove for U-flat.
 * Tool data is NEVER invented: with no matching
 * recorded tool the groove is named
 * engraving_not_flown and its artifacts stand.
 * angle_tolerance_deg (default 2) is the V-bit
 * included-angle match tolerance. */
export interface EngravingFlyConfig {
  fly: boolean;
  vbit_angle_deg?: number;
  vbit_dia_mm?: number;
  angle_tolerance_deg?: number;
  ball_dia_mm?: number;
  endmill_dia_mm?: number;
}

/** Modeled keyhole hanging slot fly
 * (v428keyholeslot): opt-in only — absent/false =
 * prior classification byte-identical (the entry/slot/
 * undercut read as pocket/profile geometry and the
 * retaining lip is pocket-cleared or unnamed post
 * work). fly=true asks the classifier to measure the
 * modeled keyhole (entry hole, narrow slot, undercut
 * lip) from the solid and fly it with a recorded
 * keyhole/T-slot bit whose cutter dia, neck dia and
 * cutter height match the measured undercut: name it
 * here (cutter_dia_mm + neck_dia_mm +
 * cutter_height_mm together, neck_length_mm optional
 * recorded neck length the lip must fit) or record a
 * t-slot in the tool crib; with neither matching, the
 * slot is named keyhole_not_flown and its census
 * artifacts stand. Tool data is NEVER invented. */
export interface KeyholeFlyConfig {
  fly: boolean;
  cutter_dia_mm?: number;
  neck_dia_mm?: number;
  cutter_height_mm?: number;
  neck_length_mm?: number;
}

/** Modeled T-slot groove fly (v428tslotgroove):
 * opt-in only — absent/false = prior classification
 * byte-identical (the slot/undercut read as pocket/
 * profile geometry and the retaining lips are pocket-
 * cleared or unnamed post work). fly=true asks the
 * classifier to measure the modeled T-slot groove
 * (entry widening, narrow top slot, undercut lips)
 * from the solid and fly it with a recorded T-slot
 * bit whose cutter dia, neck dia and cutter height
 * match the measured undercut: name it here
 * (cutter_dia_mm + neck_dia_mm + cutter_height_mm
 * together, neck_length_mm optional recorded neck
 * length the lip must fit) or record a t-slot in the
 * tool crib; with neither matching, the groove is
 * named tslot_not_flown and its census artifacts
 * stand. Tool data is NEVER invented. */
export interface TslotFlyConfig {
  fly: boolean;
  cutter_dia_mm?: number;
  neck_dia_mm?: number;
  cutter_height_mm?: number;
  neck_length_mm?: number;
}

/** Modeled dovetail groove fly (v428dovetailgroove):
 * opt-in only — absent/false = prior classification
 * byte-identical (the angled walls read as pocket/
 * profile geometry and are pocket-cleared or unnamed
 * post work). fly=true asks the classifier to measure
 * the modeled dovetail groove (entry widening or open
 * end, narrow top opening widening at the wall angle
 * to a wider flat floor) from the solid and fly it
 * with a recorded dovetail bit whose cutter dia
 * matches the floor width, angle_deg (from vertical,
 * the dovetail-bit convention) matches the wall angle
 * and cutter height reaches the depth: name it here
 * (cutter_dia_mm + angle_deg + cutter_height_mm
 * together) or record a dovetail in the tool crib;
 * with neither matching, the groove is named
 * dovetail_not_flown and its census artifacts stand.
 * Tool data is NEVER invented. */
export interface DovetailFlyConfig {
  fly: boolean;
  cutter_dia_mm?: number;
  angle_deg?: number;
  cutter_height_mm?: number;
}

/** Modeled fluting groove fly (v428flutinggroove):
 * opt-in only — absent/false = prior classification
 * byte-identical (the concave half-round channel reads
 * as a through slot / post-process fillet and is
 * through-cut or unnamed post work). fly=true asks the
 * classifier to measure the modeled fluting channel
 * (centreline/endpoints/direction, channel radius,
 * opening width, depth, end form, face) from the solid
 * and fly it in one centreline pass with a recorded
 * core-box (cove) bit whose radius matches the
 * measured channel radius: name it here (radius_mm)
 * or record a core-box in the tool crib; a ball-nose
 * is never silently substituted, and with neither
 * matching, the groove is named fluting_not_flown and
 * its census artifacts stand. Tool data is NEVER
 * invented. */
export interface FlutingFlyConfig {
  fly: boolean;
  radius_mm?: number;
}

/** Modeled dado/housing groove fly (v428dadoedge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the rectangular groove reads as a
 * generic pocket / second-side pocket, mating shelf
 * clearance unmeasured). fly=true asks the classifier
 * to measure the modeled dado (span/terminations,
 * width/depth/floor/walls, face) from the solid and
 * fly it before profile with a recorded endmill no
 * wider than the groove: name it here (dia_mm) or
 * record endmills in the tool crib (largest no wider
 * than the groove); exact-width = one centreline
 * pass, smaller = contour + multi-passes. Optional
 * shelf_thickness_mm records the mating shelf so
 * clearance (groove width - shelf) is measured;
 * absent, clearance is measured only against an
 * exactly-one span-matching shelf part in the job,
 * else named unmeasured. Tool/shelf data is NEVER
 * invented; interference / no matching tool names
 * dado_not_flown and census artifacts stand. */
export interface DadoFlyConfig {
  fly: boolean;
  dia_mm?: number;
  shelf_thickness_mm?: number;
}

/** Modeled closed mortise fly (v428mortiseedge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the shallow wide slot reads as a
 * generic pocket / second-side pocket, biscuit
 * clearance unmeasured). fly=true asks the classifier
 * to measure the modeled mortise (length/width/depth/
 * floor/walls/corner radius, face) from the solid and
 * fly it before profile with a recorded endmill no
 * wider than the mortise: name it here (dia_mm) or
 * record endmills in the tool crib (largest no wider
 * than the mortise); exact-width = one centreline
 * pass, smaller = contour + multi-passes. Optional
 * tenon_thickness_mm + tenon_width_mm +
 * tenon_length_mm (all three together) record the
 * biscuit so span/width/depth clearances
 * are measured; absent, clearance is measured only
 * against an exactly-one mating slot in the
 * job, else named unmeasured. Tool/biscuit data is
 * NEVER invented; interference/bottoming / no
 * matching tool names mortise_not_flown and census
 * artifacts stand. */
export interface MortiseFlyConfig {
  fly: boolean;
  dia_mm?: number;
  tenon_thickness_mm?: number;
  tenon_width_mm?: number;
  tenon_length_mm?: number;
}
/** Modeled biscuit slot fly (v428biscuitslot):
 * opt-in only — absent/false = prior classification
 * byte-identical (the closed blind socket reads as a
 * generic pocket / second-side pocket, mating tenon
 * clearance unmeasured). fly=true asks the classifier
 * to measure the modeled biscuit slot (span/width/depth/
 * size class/
 * floor/walls/corner radius, face) from the solid and
 * fly it before profile with a recorded endmill no
 * wider than the slot: name it here (dia_mm) or
 * record endmills in the tool crib (largest no wider
 * than the slot); exact-width = one centreline
 * pass, smaller = contour + multi-passes. Optional
 * biscuit_width_mm + biscuit_length_mm +
 * biscuit_thickness_mm (all three together) record the
 * mating tenon so thickness/width/depth clearances
 * are measured; absent, clearance is measured only
 * against an exactly-one mating tenon part in the
 * job, else named unmeasured. Tool/tenon data is
 * NEVER invented; interference/bottoming / no
 * matching tool names biscuit_not_flown and census
 * artifacts stand. */
export interface BiscuitFlyConfig {
  fly: boolean;
  dia_mm?: number;
  biscuit_width_mm?: number;
  biscuit_length_mm?: number;
  biscuit_thickness_mm?: number;
}
/** Modeled pocket-screw slot fly (v428pocketscrew):
 * opt-in only — absent/false = prior classification
 * byte-identical (the open stepped slot reads as
 * generic pockets / second-side pockets, screw angle/
 * entry/exit/seat/clearance unmeasured; a closed
 * angled tunnel reads as post-process work). fly=true
 * asks the classifier to measure the modeled stepped
 * pocket-screw slot (head pocket, seat step, pilot
 * slot, exit point, implied screw angle, face) from
 * the solid and fly it before profile with a recorded
 * endmill no wider than the pilot slot: name it here
 * (dia_mm) or record endmills in the tool crib
 * (largest no wider than the pilot); exact-width =
 * one centreline pilot pass, smaller = contour +
 * multi-passes. Optional screw_head_dia_mm +
 * screw_head_height_mm + screw_shank_dia_mm +
 * screw_length_mm (all four together) record the
 * screw so head/seat/shank clearances and penetration
 * past the exit are measured (penetration vs mating
 * thickness only with exactly-one mating part);
 * absent, clearance is named unmeasured. Tool/screw
 * data is NEVER invented; interference / no matching
 * tool / closed angled tunnel names
 * pocketscrew_not_flown and census artifacts stand. */
export interface PocketScrewFlyConfig {
  fly: boolean;
  dia_mm?: number;
  screw_head_dia_mm?: number;
  screw_head_height_mm?: number;
  screw_shank_dia_mm?: number;
  screw_length_mm?: number;
}

/** Modeled hinge cup fly (v428hingecup): opt-in
 * only — absent/false = prior classification
 * byte-identical (the cup reads as a generic pocket /
 * second-side pocket, pilots as generic drills,
 * hinge seat unmeasured). fly=true asks the
 * classifier to measure the modeled cup (centre/dia/
 * depth/floor, pilot pattern, edge distance/land,
 * face) from the solid and fly the cup before profile
 * with a recorded endmill no wider than the cup: name
 * it here (dia_mm) or record endmills in the tool
 * crib (largest no wider than the cup); exact-dia =
 * one centre plunge, smaller = contour + concentric
 * clearing rings. Optional hinge_cup_dia_mm +
 * hinge_cup_depth_mm + hinge_pilot_spacing_mm +
 * hinge_pilot_dia_mm (all four together) record the
 * hinge so seat clearances are measured; absent, seat
 * is named unmeasured. Tool/hinge data is NEVER
 * invented; interference/bottoming / no matching
 * tool names hingecup_not_flown and census artifacts
 * stand. */
export interface HingecupFlyConfig {
  fly: boolean;
  dia_mm?: number;
  hinge_cup_dia_mm?: number;
  hinge_cup_depth_mm?: number;
  hinge_pilot_spacing_mm?: number;
  hinge_pilot_dia_mm?: number;
}

/** Modeled cam lock fly (v428camlock): opt-in
 * only — absent/false = prior classification
 * byte-identical (the housing reads as a generic pocket /
 * second-side pocket, bolts as generic drills,
 * cam seat unmeasured). fly=true asks the
 * classifier to measure the modeled housing (centre/dia/
 * depth/floor, bolt pattern, edge distance/land,
 * face) from the solid and fly the housing before profile
 * with a recorded endmill no wider than the housing: name
 * it here (dia_mm) or record endmills in the tool
 * crib (largest no wider than the housing); exact-dia =
 * one centre plunge, smaller = contour + concentric
 * clearing rings. Optional cam_dia_mm +
 * cam_depth_mm + cam_bolt_dia_mm +
 * cam_bolt_dia_mm (all four together) record the
 * cam so seat clearances are measured; absent, seat
 * is named unmeasured. Tool/cam data is NEVER
 * invented; interference/bottoming / no matching
 * tool names camlock_not_flown and census artifacts
 * stand. */
export interface CamlockFlyConfig {
  fly: boolean;
  dia_mm?: number;
  cam_dia_mm?: number;
  cam_depth_mm?: number;
  cam_bolt_dia_mm?: number;
}

/** Modeled shelf-pin fly (v428shelfpin): opt-in
 * only — absent/false = prior classification
 * byte-identical (the row reads as generic drills /
 * second-side holes, pitch/edge/fit unmeasured).
 * fly=true asks the classifier to measure the modeled
 * row (centres/dia/depth, pitch/dev/straightness,
 * edge distance/land, face) from the solid and fly it
 * before profile with a recorded tool exact-dia to
 * the hole: name it here (dia_mm) or record endmills
 * in the tool crib (exact-dia match). Optional
 * pin_dia_mm + pin_length_mm (both together) record
 * the pin so fit clearances are measured; absent, fit
 * is named unmeasured. Tool/pin data is NEVER
 * invented; interference/bottoming / no matching tool
 * names shelfpin_not_flown and census artifacts
 * stand. */
export interface ShelfpinFlyConfig {
  fly: boolean;
  dia_mm?: number;
  pin_dia_mm?: number;
  pin_length_mm?: number;
}

/** Modeled fold/miter-fold V-groove fly
 * (v428foldvgroove): opt-in only — absent/false =
 * prior classification byte-identical (the paired
 * slanted walls read as post-process chamfers, groove
 * angle/depth/apex/hinge skin unmeasured). fly=true
 * asks the classifier to measure the modeled fold
 * groove (apex span/endpoints, opening width, depth,
 * included angle, thickness, remaining hinge skin,
 * face) from the solid and fly it before profile with
 * a recorded V-bit whose angle matches the included
 * angle within angle_tolerance_deg (default 2) and
 * whose dia reaches the opening width: name it here
 * (vbit_angle_deg + vbit_dia_mm together) or record a
 * v-bit in the tool crib. Optional fold_angle_deg
 * records the desired interior fold corner angle so
 * fold clearance (fold angle - included angle) is
 * measured; absent, fold clearance is named
 * unmeasured. Tool/fold data is NEVER invented;
 * interference / no matching tool names
 * foldvgroove_not_flown and census artifacts stand. */
export interface FoldvgrooveFlyConfig {
  fly: boolean;
  vbit_angle_deg?: number;
  vbit_dia_mm?: number;
  angle_tolerance_deg?: number;
  fold_angle_deg?: number;
}

/** Modeled vent slot fly (v428ventslot): opt-in
 * only — absent/false = prior classification
 * byte-identical (the array reads as a generic
 * THROUGH_CUT, pitch/land/open area unmeasured).
 * fly=true asks the classifier to measure the modeled
 * array (centres/length/width/depth, pitch/dev/
 * alignment, land/edge land, open area + panel ratio,
 * face) from the solid and fly it before profile with
 * a recorded endmill no wider than the slot: name it
 * here (dia_mm) or record endmills in the tool crib
 * (largest fitting). Optional required_open_area_mm2
 * records the airflow requirement so the ratio is
 * measured; absent, airflow is named unmeasured.
 * Tool/requirement data is NEVER invented;
 * insufficient airflow / no matching tool names
 * ventslot_not_flown and census artifacts stand. */
export interface VentslotFlyConfig {
  fly: boolean;
  dia_mm?: number;
  required_open_area_mm2?: number;
}

/** Modeled O-ring groove fly (v428orringgroove):
 * opt-in only — absent/false = prior classification
 * byte-identical (the groove reads as a generic
 * pocket / second-side pocket, seal seat unmeasured).
 * fly=true asks the classifier to measure the modeled
 * annular groove (centre, inner/outer radii, width/
 * depth, floor area, edge/bore lands, face) from the
 * solid and fly it before profile with a recorded
 * endmill no wider than the groove width: name it
 * here (dia_mm) or record endmills in the tool crib
 * (largest fitting). Optional ring_cross_section_mm +
 * ring_inner_dia_mm (both together) record the O-ring
 * so squeeze/width clearance/stretch are measured;
 * absent, seat is named unmeasured. Tool/ring data is
 * NEVER invented; no squeeze/crush/interference/
 * over-stretch / no matching tool names
 * orringgroove_not_flown and census artifacts stand. */
export interface OrringgrooveFlyConfig {
  fly: boolean;
  dia_mm?: number;
  ring_cross_section_mm?: number;
  ring_inner_dia_mm?: number;
}

/** Modeled kerf-bend living hinge fly
 * (v428kerfbend): opt-in only — absent/false = prior
 * classification byte-identical (the pattern reads as
 * a generic pocket / second-side pocket, pitch/land/
 * skin/bend unmeasured). fly=true asks the classifier
 * to measure the modeled pattern (centres/length/
 * width/depth/thickness/skin, pitch/dev/alignment,
 * land/edge land, pattern span, face) from the solid
 * and fly it before profile with a recorded endmill
 * no wider than the slot: name it here (dia_mm) or
 * record endmills in the tool crib (largest fitting).
 * Optional bend_radius_mm + bend_angle_deg together
 * record the bend so clearance/strain are measured;
 * absent, bend is named unmeasured. Tool/bend data is
 * NEVER invented; insufficient/tight bend / no
 * matching tool names kerfbend_not_flown and census
 * artifacts stand. */
export interface KerfbendFlyConfig {
  fly: boolean;
  dia_mm?: number;
  bend_radius_mm?: number;
  bend_angle_deg?: number;
}

/** Common-line shared-edge fly (v428commonline):
 * opt-in only — absent/false = prior layout
 * byte-identical (adjacent parts pack at the
 * tool-spacing gap D_A + D_B + web and each profile
 * is cut separately). fly=true asks layout to pack an
 * eligible adjacent pair (rectangular outlines, full
 * straight facing edge, equal thickness, equal
 * recorded profile tool) at a one-kerf gap and fly
 * the shared centreline exactly once before the
 * trimmed profiles, with tab bridges on the shared
 * segment. dia_mm optionally records the kerf tool
 * diameter; it must match both parts' recorded
 * profile tool (config/crib tooling only, never
 * invented/substituted) or commonline_not_flown is
 * named and separate profiles stand. */
export interface CommonlineFlyConfig {
  fly: boolean;
  dia_mm?: number;
}

/** Modeled pencil trace fly (v428penciltrace):
 * opt-in only — absent/false = prior classification
 * byte-identical (the valley reads as post-process
 * chamfer/fillet + through-cut, contact line/leftover
 * unmeasured). fly=true asks the classifier to measure
 * the modeled valley (contact line/fillet radius/
 * depth/opening width/wall angle/edge land) from the
 * solid and fly valley finishing passes + a final
 * pencil trace along the contact line before profile
 * with a recorded ball-nose fitting the fillet: name
 * it here (ball_dia_mm) or record ball-noses in the
 * tool crib (largest fitting). Optional
 * raster_stepover_mm records the raster stepover the
 * leftover scallop is measured against; absent, half
 * the ball dia. Tool/stepover data is NEVER invented;
 * no matching tool names penciltrace_not_flown and
 * census artifacts stand. */
export interface PenciltraceFlyConfig {
  fly: boolean;
  ball_dia_mm?: number;
  raster_stepover_mm?: number;
}

/** Modeled waterline fly (v428waterline): opt-in
 * only — absent/false = prior classification
 * byte-identical (the steep crater reads as a v-carve
 * tapered pocket / post-process taper, slope/levels/
 * scallop unmeasured). fly=true asks the classifier
 * to measure the modeled steep conical wall (centre/
 * opening+floor radii/depth/wall angle/edge land)
 * from the solid and fly constant-Z contour levels at
 * a recorded stepdown before profile with a recorded
 * ball-nose fitting the floor: name it here
 * (ball_dia_mm) or record ball-noses in the tool crib
 * (largest fitting). Optional stepdown_mm records the
 * maximum Z stepdown (absent, ball dia/4); optional
 * raster_stepover_mm records the raster stepover the
 * raster-only scallop is measured against (absent,
 * ball dia/2). Tool/stepdown/stepover data is NEVER
 * invented; no matching tool names
 * waterline_not_flown and census artifacts stand. */
export interface WaterlineFlyConfig {
  fly: boolean;
  ball_dia_mm?: number;
  stepdown_mm?: number;
  raster_stepover_mm?: number;
}

/** Modeled flowline fly (v428flowline): opt-in
 * only — absent/false = prior classification
 * byte-identical (the wide trough reads as a
 * through-cut + post-process fillet, boundary span/
 * arc/stepover/scallop unmeasured). fly=true asks
 * the classifier to measure the modeled trough
 * (centreline/radius/depth/boundary span+angle/arc/
 * edge land) from the solid and fly flow passes
 * along the length at a recorded arc stepover
 * between the boundary curves before profile with a
 * recorded ball-nose fitting the radius: name it
 * here (ball_dia_mm) or record ball-noses in the
 * tool crib (largest fitting). Optional stepover_mm
 * records the maximum arc stepover (absent, ball
 * dia/2); optional raster_stepover_mm records the
 * planar raster stepover the raster-only scallop is
 * measured against (absent, ball dia/2). Tool/
 * stepover data is NEVER invented; no matching tool
 * names flowline_not_flown and census artifacts
 * stand. */
export interface FlowlineFlyConfig {
  fly: boolean;
  ball_dia_mm?: number;
  stepover_mm?: number;
  raster_stepover_mm?: number;
}

/** Measured peck drilling fly (v428peckdrill):
 * opt-in only — absent/false = prior classification
 * byte-identical (generic drill pecks a fixed 1x dia,
 * ratio/increment unmeasured). fly=true asks the
 * classifier to measure deep holes (depth/dia >= 3)
 * and fly a recorded peck cycle before profile with a
 * recorded drill: name it here (dia_mm, must equal the
 * hole dia) or record drills in the tool crib (exact
 * dia). Optional peck_increment_mm (dia/4..dia; absent
 * dia/2) and retract_mm (0.5..10; absent 2). Tool data
 * is NEVER invented and an endmill bore is never
 * substituted; no matching drill names
 * peckdrill_not_flown and the generic drill stands. */
export interface PeckdrillFlyConfig {
  fly: boolean;
  dia_mm?: number;
  peck_increment_mm?: number;
  retract_mm?: number;
}

/** Spot/center drill before drilling (v428spotdrill):
 * opt-in only — absent/false = prior classification
 * byte-identical (holes drill directly, entry
 * unprepared). fly=true asks the classifier to measure
 * each eligible hole (dia 2..12) and fly a spot cone
 * before its drill with a recorded spot/center drill:
 * name it here (dia_mm + angle_deg together) or record
 * a spot-drill SD<angle>-<dia> in the tool crib.
 * Optional spot_dia_mm records the spot diameter at
 * the opening (absent, min(hole dia, tool dia)); it
 * must sit at spot/hole ratio 0.4..1 and within the
 * tool's reach. Tool data is NEVER invented and an
 * endmill/V-bit is never substituted; no matching
 * spot drill names spotdrill_not_flown and the plain
 * drill stands. */
export interface SpotdrillFlyConfig {
  fly: boolean;
  dia_mm?: number;
  angle_deg?: number;
  spot_dia_mm?: number;
}

/** Precision reaming after drill (v428reamerfinish):
 * opt-in only — absent/false = prior classification
 * byte-identical (holes drilled at final dia, left
 * as-drilled). fly=true asks the classifier to drill
 * each eligible hole (dia 3..12) UNDERSIZE leaving a
 * measured radial stock allowance, then finish with a
 * recorded reamer of exactly the hole dia: name it
 * here (dia_mm) or record a reamer RM<dia> in the
 * tool crib. Optional drill_dia_mm records the
 * undersize drill, optional stock_mm the radial
 * allowance (absent both, a crib drill in band or
 * the 0.15 mm default). Tool data is NEVER invented
 * and an endmill/drill is never substituted for the
 * reamer; no matching reamer names
 * reamerfinish_not_flown and the plain drill stands. */
export interface ReamerfinishFlyConfig {
  fly: boolean;
  dia_mm?: number;
  drill_dia_mm?: number;
  stock_mm?: number;
}

/** Rigid tapping cycle (v428rigidtapping): opt-in
 * only — absent/false = prior classification
 * byte-identical (tap-drill hole stands, threading
 * unnamed hand-tap work or thread-milled). fly=true
 * with a named metric thread (e.g. "M6x1.0" — pitch
 * always named) asks the classifier to census holes
 * matching the tap-drill dia and fly a synchronized
 * tap cycle after the tap drill. The tap is NEVER
 * invented: name it here (tap_dia_mm + tap_pitch_mm +
 * tap_reach_mm together) or record a tap
 * TAP<dia>P<pitch> with reach in the tool crib; the
 * spindle is recorded here (spindle_rpm) or on the
 * crib tap's feeds — with neither, rigidtapping_not_
 * flown. Feed is pitch x spindle, never a table.
 * thread_depth_mm names the full-thread depth (absent
 * = through depth less one pitch, reversal at the far
 * face, or blind depth less 1.5 pitches);
 * hole_tolerance_mm names how far the drilled hole
 * may sit from the tap-drill dia (default 0.15). */
export interface RigidtappingFlyConfig {
  fly: boolean;
  thread: string;
  tap_dia_mm?: number;
  tap_pitch_mm?: number;
  tap_reach_mm?: number;
  spindle_rpm?: number;
  thread_depth_mm?: number;
  hole_tolerance_mm?: number;
}

/** Helical bore interpolation fly (v428helicalbore):
 * opt-in only — absent/false = prior classification
 * byte-identical (generic bore helices at tool
 * stepdown, pitch unmeasured, plan may drill).
 * fly=true asks the classifier to measure precision
 * bores (dia 12..20) and fly helical interpolation
 * at a recorded pitch + finish revolution before
 * profile with a recorded endmill: name it here
 * (dia_mm) or record endmills in the tool crib
 * (largest fitting the bore territory). Optional
 * pitch_mm (tool dia/8..dia/2; absent dia/4). Tool
 * data is NEVER invented and a drill is never
 * substituted; no fitting endmill names
 * helicalbore_not_flown and the generic bore/drill
 * stands. */
export interface HelicalboreFlyConfig {
  fly: boolean;
  dia_mm?: number;
  pitch_mm?: number;
}

/** Trochoidal slot fly (v428trochoidalslot): opt-in
 * only — absent/false = prior classification
 * byte-identical (generic pocket clearing, engagement
 * unmeasured). fly=true asks the classifier to
 * measure a narrow rectangular slot wider than one
 * tool diameter and fly trochoidal loops + wall
 * finish before profile with a recorded endmill:
 * name it here (dia_mm) or record endmills in the
 * tool crib (largest fitting the slot territory).
 * Optional pitch_mm (dia/10..dia/2.5; absent dia/5,
 * 20% engagement) and stepdown_mm (dia/8..dia;
 * absent dia/2). Tool data is NEVER invented and no
 * silent substitution; no fitting endmill names
 * trochoidalslot_not_flown and the generic pocket
 * stands. */
export interface TrochoidalslotFlyConfig {
  fly: boolean;
  dia_mm?: number;
  pitch_mm?: number;
  stepdown_mm?: number;
}

/** Ramp entry fly (v428rampentry): opt-in only —
 * absent/false = prior classification byte-identical
 * (generic pocket clearing, entry ramp unmeasured).
 * fly=true asks the classifier to measure a blind
 * rectangular pocket and fly a ramp entry along the
 * wall ring at a recorded angle before clearing
 * rings + profile with a recorded endmill: name it
 * here (dia_mm) or record endmills in the tool crib
 * (largest fitting the pocket territory). Optional
 * angle_deg (1..6; absent 3), stepdown_mm
 * (dia/8..dia; absent dia/2) and stepover_mm
 * (dia/4..dia/2; absent dia/2). Tool data is NEVER
 * invented and no silent substitution; no fitting
 * endmill / entry longer than the wall ring names
 * rampentry_not_flown and the generic pocket
 * stands. */
export interface RampentryFlyConfig {
  fly: boolean;
  dia_mm?: number;
  angle_deg?: number;
  stepdown_mm?: number;
  stepover_mm?: number;
}

/** Plunge roughing fly (v428plungeroughing):
 * opt-in only — absent/false = prior classification
 * byte-identical (generic/adaptive lateral pocket
 * clearing full depth). fly=true asks the classifier
 * to measure a deep rectangular blind pocket and
 * plunge-rough it axially on a measured grid with a
 * recorded endmill (dia_mm here, or the largest
 * fitting endmill in the tool crib), leaving a
 * measured wall/floor allowance for the finish
 * sequence (wall-ring levels + floor raster).
 * Optional pitch_mm (0.4..0.85 dia; absent 0.7 dia),
 * wall_allowance_mm / floor_allowance_mm
 * (0.3..2.0; absent 0.8). Tool data is NEVER
 * invented and no silent substitution; no fitting
 * endmill / shallow / slot / allowance or overlap
 * out of band names plungeroughing_not_flown and
 * the generic pocket stands. */
export interface PlungeroughingFlyConfig {
  fly: boolean;
  dia_mm?: number;
  pitch_mm?: number;
  wall_allowance_mm?: number;
  floor_allowance_mm?: number;
}

/** Spiral finish fly (v428spiralfinish): opt-in
 * only — absent/false = prior classification
 * byte-identical (generic pocket clearing, floor
 * witness unmeasured). fly=true asks the classifier
 * to measure a circular blind pocket / round dish
 * floor and fly a constant-stepover Archimedean
 * spiral finish (helical wall-ring entry per level,
 * spiral inward crossing the centre once, before
 * profile) with a recorded ball-nose or endmill:
 * name it here (dia_mm + tool_kind) or record
 * ball-nose/endmill tools in the tool crib (largest
 * fitting the disc territory). Optional
 * stepover_mm (dia/8..dia/2; absent dia/4) and
 * stepdown_mm (dia/8..dia; absent dia/2). Tool data
 * is NEVER invented and no silent substitution; no
 * fitting tool / non-circular pocket names
 * spiralfinish_not_flown and the generic pocket
 * stands. */
export interface SpiralfinishFlyConfig {
  fly: boolean;
  dia_mm?: number;
  tool_kind?: "endmill" | "ball-nose";
  stepover_mm?: number;
  stepdown_mm?: number;
}

/** Flatland finish fly (v428flatlandfinish): opt-in
 * only — absent/false = prior classification
 * byte-identical (generic pocket clearing, flat
 * witness unmeasured). fly=true asks the classifier
 * to measure terraced rectangular flats at >= 2
 * distinct Z levels and fly a fine-stepover raster
 * on the flats only (tool centre inset one tool
 * radius from every wall, steep-wall passes 0,
 * before profile) with a recorded ball-nose or
 * endmill: name it here (dia_mm + tool_kind) or
 * record ball-nose/endmill tools in the tool crib
 * (largest fitting every flat). Optional
 * stepover_mm (dia/8..dia/2; absent dia/4) and
 * stepdown_mm (dia/8..dia; absent dia/2). Tool data
 * is NEVER invented and no silent substitution; no
 * fitting tool / single-level / nested flats name
 * flatlandfinish_not_flown and the generic pocket
 * stands. */
export interface FlatlandfinishFlyConfig {
  fly: boolean;
  dia_mm?: number;
  tool_kind?: "endmill" | "ball-nose";
  stepover_mm?: number;
  stepdown_mm?: number;
}

/** Profile lead-in/out fly (v428leadinout): opt-in
 * only — absent/false = prior classification
 * byte-identical (generic radial ramp on-wall start,
 * no lead-out/overlap). fly=true asks the classifier
 * to measure the closed profile (perimeter, longest
 * straight start edge) and fly tangent lead-in/out
 * arcs + overlap with a recorded endmill: name it
 * here (dia_mm) or record endmills in the tool crib
 * (largest fitting the start-edge land). Optional
 * radius_mm (dia/2..2*dia; absent dia), angle_deg
 * (45..120; absent 90) and overlap_mm (dia/4..dia;
 * absent dia/2). Tool data is NEVER invented and no
 * silent substitution; no fitting endmill / no
 * straight start edge names leadinout_not_flown and
 * the generic profile stands. */
export interface LeadinoutFlyConfig {
  fly: boolean;
  dia_mm?: number;
  radius_mm?: number;
  angle_deg?: number;
  overlap_mm?: number;
}

/** Onion-skin profile holding fly (v428onionskin):
 * opt-in only — absent/false = prior classification
 * byte-identical (tabbed profile, tabs stand).
 * fly=true asks the classifier to measure the closed
 * profile (perimeter, stock thickness) and fly the
 * profile pass stopping at a measured skin above the
 * stock bottom, tabs replaced (never both silently),
 * then a final sever pass last at full depth, with a
 * recorded endmill: name it here (dia_mm) or record
 * endmills in the tool crib (largest fitting).
 * Optional skin_mm (0.3..2.0, at most depth/4;
 * absent clamp(depth/20, 0.4, 1.0)). Tool/skin data
 * is NEVER invented and no silent substitution; no
 * fitting endmill / skin out of territory names
 * onionskin_not_flown and the tabbed profile stands. */
export interface OnionskinFlyConfig {
  fly: boolean;
  dia_mm?: number;
  skin_mm?: number;
}

/** Modeled tenon fly (v428tenonedge): opt-in only —
 * absent/false = prior classification byte-identical
 * (the protruding tongue reads as a generic pocket /
 * second-side pocket, mating mortise clearance
 * unmeasured). fly=true asks the classifier to
 * measure the modeled tenon (shoulder/tip planes,
 * length/width/thickness, cheek depth(s), side
 * shoulders, board thickness) from the solid and fly
 * each cheek before profile with a recorded endmill
 * no wider than the tenon width: name it here
 * (dia_mm) or record endmills in the tool crib
 * (largest no wider than the width); exact-width =
 * one centreline pass, smaller = contour +
 * multi-passes. Optional mortise_width_mm +
 * mortise_length_mm + mortise_depth_mm (all three
 * together) record the mating mortise so
 * thickness/width/depth clearances are measured;
 * absent, clearance is measured only against an
 * exactly-one mating mortise part in the job, else
 * named unmeasured. Tool/mortise data is NEVER
 * invented; interference/bottoming / no matching
 * tool names tenon_not_flown and census artifacts
 * stand. */
export interface TenonFlyConfig {
  fly: boolean;
  dia_mm?: number;
  mortise_width_mm?: number;
  mortise_length_mm?: number;
  mortise_depth_mm?: number;
}

/** Modeled ogee edge fly (v428ogeeedge): opt-in only —
 * absent/false = prior classification byte-identical
 * (the S-curve edge reads as a rebate pocket / post-
 * process fillet and is rebated or unnamed post work).
 * fly=true asks the classifier to measure each modeled
 * ogee edge (span/terminations, profile width/height,
 * concave+convex radii, inflection, face) from the
 * solid and fly it in one contour pass with a recorded
 * ogee bit whose profile matches the measured S-curve:
 * name it here (dia_mm + profile_width_mm +
 * profile_height_mm + concave_radius_mm +
 * convex_radius_mm together) or record an ogee bit in
 * the tool crib; a roundover/cove/core-box bit is
 * never silently substituted, and with neither
 * matching, the edge is named ogee_not_flown and its
 * census artifacts stand. Tool data is NEVER
 * invented. */
export interface OgeeFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  concave_radius_mm?: number;
  convex_radius_mm?: number;
}

/** Modeled cove edge fly (v428coveedge): opt-in only —
 * absent/false = prior classification byte-identical
 * (the concave edge reads as a post-process fillet and
 * is unnamed post work). fly=true asks the classifier
 * to measure each modeled cove edge (span/terminations,
 * profile width/height, concave radius + arc centre,
 * face) from the solid and fly it in one contour pass
 * with a recorded cove bit whose profile matches the
 * measured curve: name it here (dia_mm +
 * profile_width_mm + profile_height_mm + radius_mm
 * together) or record a cove bit in the tool crib; a
 * roundover/ogee/core-box bit is never silently
 * substituted, and with neither matching, the edge is
 * named cove_not_flown and its census artifacts stand.
 * Tool data is NEVER invented. */
export interface CoveFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  radius_mm?: number;
}

/** Modeled thumbnail edge fly (v428thumbnailedge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the thumbnail reads as a sculpted
 * extrusion surface + post-process fillet and is
 * unnamed post work). fly=true asks the classifier
 * to measure each modeled thumbnail edge
 * (span/terminations, profile width/height, crown
 * ellipse semi-axes + centre, fillet radius +
 * centre, shoulder, face) from the solid and fly it
 * in one contour pass with a recorded thumbnail bit
 * whose profile matches the measured edge: name it
 * here (dia_mm + profile_width_mm +
 * profile_height_mm + crown_a_mm + crown_b_mm +
 * fillet_radius_mm together) or record a thumbnail
 * bit in the tool crib; a roundover/bead/cove/ogee/
 * core-box bit is never silently substituted, and
 * with neither matching, the edge is named
 * thumbnail_not_flown and its census artifacts
 * stand. Tool data is NEVER invented. */
export interface ThumbnailFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  crown_a_mm?: number;
  crown_b_mm?: number;
  fillet_radius_mm?: number;
}

/** Modeled astragal edge fly (v428astragaledge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the astragal reads as a rebate
 * pocket + post-process fillets and is unnamed post
 * work). fly=true asks the classifier to measure
 * each modeled astragal edge (span/terminations,
 * profile width/height, half-round radius + centre,
 * both quirk radii + centres, ledge, face top/
 * bottom) from the solid and fly it in one contour
 * pass with a recorded astragal bit whose profile
 * matches the measured edge: name it here (dia_mm +
 * profile_width_mm + profile_height_mm +
 * bead_radius_mm + top_quirk_radius_mm +
 * bottom_quirk_radius_mm together) or record an
 * astragal bit in the tool crib; a bead/roundover/
 * cove/ogee/thumbnail/core-box bit is never silently
 * substituted, and with neither matching, the edge
 * is named astragal_not_flown and its census
 * artifacts stand. Tool data is NEVER invented. */
export interface AstragalFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  bead_radius_mm?: number;
  top_quirk_radius_mm?: number;
  bottom_quirk_radius_mm?: number;
}

/** Modeled ovolo edge fly (v428ovoloedge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the ovolo reads as a rebate
 * pocket + post-process fillets and is unnamed post
 * work). fly=true asks the classifier to measure
 * each modeled ovolo edge (span/terminations,
 * profile width/height, crown radius + centre,
 * both fillet radii + centres, ledge, face top/
 * bottom) from the solid and fly it in one contour
 * pass with a recorded ovolo bit whose profile
 * matches the measured edge: name it here (dia_mm +
 * profile_width_mm + profile_height_mm +
 * crown_radius_mm + top_fillet_radius_mm +
 * bottom_fillet_radius_mm together) or record an
 * ovolo bit in the tool crib; a bead/roundover/
 * cove/ogee/thumbnail/core-box bit is never silently
 * substituted, and with neither matching, the edge
 * is named ovolo_not_flown and its census
 * artifacts stand. Tool data is NEVER invented. */
export interface OvoloFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  crown_radius_mm?: number;
  top_fillet_radius_mm?: number;
  bottom_fillet_radius_mm?: number;
}

/** Modeled scotia edge fly (v428scotiaedge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the scotia reads as a rebate
 * pocket + post-process fillets and is unnamed post
 * work). fly=true asks the classifier to measure
 * each modeled scotia edge (span/terminations,
 * profile width/height, scoop radius + centre,
 * both fillet radii + centres, ledge, face top/
 * bottom) from the solid and fly it in one contour
 * pass with a recorded scotia bit whose profile
 * matches the measured edge: name it here (dia_mm +
 * profile_width_mm + profile_height_mm +
 * scoop_radius_mm + top_fillet_radius_mm +
 * bottom_fillet_radius_mm together) or record an
 * scotia bit in the tool crib; a bead/roundover/
 * cove/ogee/thumbnail/core-box bit is never silently
 * substituted, and with neither matching, the edge
 * is named scotia_not_flown and its census
 * artifacts stand. Tool data is NEVER invented. */
export interface ScotiaFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  scoop_radius_mm?: number;
  top_fillet_radius_mm?: number;
  bottom_fillet_radius_mm?: number;
}

/** Modeled cavetto edge fly (v428cavettoedge):
 * opt-in only — absent/false = prior classification
 * byte-identical (the cavetto reads as rebate
 * pockets + post-process fillets and is unnamed post
 * work). fly=true asks the classifier to measure
 * each modeled cavetto edge (span/terminations,
 * profile width/height, arc radius + centre,
 * bottom fillet radius + centre, ledge, top ledge,
 * top band, face top/bottom) from the solid and fly
 * it in one contour pass with a recorded cavetto bit
 * whose profile matches the measured edge: name it
 * here (dia_mm + profile_width_mm +
 * profile_height_mm + arc_radius_mm +
 * bottom_fillet_radius_mm + ledge_mm +
 * top_ledge_mm + top_band_mm together) or record a
 * cavetto bit in the tool crib; a scotia/bead/
 * roundover/cove/ogee/thumbnail/core-box bit is
 * never silently substituted, and with neither
 * matching, the edge is named cavetto_not_flown and
 * its census artifacts stand. Tool data is NEVER
 * invented. */
export interface CavettoFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  arc_radius_mm?: number;
  bottom_fillet_radius_mm?: number;
  ledge_mm?: number;
  top_ledge_mm?: number;
  top_band_mm?: number;
}

/** Modeled tongue-and-groove edge joint fly
 * (v428tonguegrooveedge): opt-in only — absent/false
 * = prior classification byte-identical (the groove
 * reads as a pocket destroying its lip, the tongue
 * bottom cheek as unnamed second-side work, mating
 * clearance unmeasured). fly=true asks the
 * classifier to measure each modeled tongue/groove
 * edge (span/terminations, protrusion/depth, tongue
 * thickness/groove width, cheeks/lips, centre
 * offset, mating clearance when both edges measure
 * on the part, face top/bottom) from the solid and
 * fly it in one contour pass with a recorded
 * tonguegroove bit set whose joint form matches the
 * measured joint: name it here (dia_mm +
 * profile_height_mm + tongue_thickness_mm +
 * groove_width_mm + tongue_protrusion_mm +
 * groove_depth_mm together) or record a
 * tonguegroove bit set in the tool crib; a scotia/
 * cove/bead/roundover/core-box bit is never silently
 * substituted, and with neither matching, the edge
 * is named tonguegroove_not_flown and its census
 * artifacts stand. Tool data is NEVER invented. */
export interface TonguegrooveFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_height_mm?: number;
  tongue_thickness_mm?: number;
  groove_width_mm?: number;
  tongue_protrusion_mm?: number;
  groove_depth_mm?: number;
}

/** Modeled finger/box joint edge fly
 * (v428fingerjointedge): opt-in only — absent/false
 * = prior classification byte-identical (pin void
 * bands and socket channels read as pockets
 * destroying pins/lips, mating clearance
 * unmeasured). fly=true asks the classifier to
 * measure each modeled pins/sockets edge
 * (span/terminations, protrusion/depth, pin
 * thickness/socket width, count, pitch, centre
 * offset, cheeks/lips, mating clearance when both
 * edges measure on the part, face top/bottom) from
 * the solid and fly it in one contour pass with a
 * recorded fingerjoint bit set whose joint form
 * matches the measured joint: name it here (dia_mm
 * + profile_height_mm + pin_thickness_mm +
 * socket_width_mm + pin_protrusion_mm +
 * socket_depth_mm + pin_count + pitch_mm +
 * pin_centre_offset_mm + socket_centre_offset_mm
 * together) or record a fingerjoint bit set in the
 * tool crib; a tonguegroove/scotia/cove/bead/
 * roundover/core-box bit is never silently
 * substituted, and with neither matching, the edge
 * is named fingerjoint_not_flown and its census
 * artifacts stand. Tool data is NEVER invented. */
export interface FingerjointFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_height_mm?: number;
  pin_thickness_mm?: number;
  socket_width_mm?: number;
  pin_protrusion_mm?: number;
  socket_depth_mm?: number;
  pin_count?: number;
  pitch_mm?: number;
  pin_centre_offset_mm?: number;
  socket_centre_offset_mm?: number;
}

/** Modeled half-lap edge joint fly
 * (v428halflapedge): opt-in only — absent/false
 * = prior classification byte-identical (lower lap
 * reads as an unnamed pocket, upper lap as manual
 * second-side work, mating clearance unmeasured).
 * fly=true asks the classifier to measure each
 * modeled half-lap edge (span/terminations, lap
 * length/thickness/depth, board height, shoulder
 * position, mating clearance when a lower + upper
 * pair measure on the part, face top/bottom) from
 * the solid and fly it in one contour pass with a
 * recorded halflap bit set whose joint form
 * matches the measured joint: name it here (dia_mm
 * + profile_height_mm + lower_thickness_mm +
 * upper_thickness_mm + lower_length_mm +
 * upper_length_mm together) or record a halflap
 * bit set in the tool crib; a tonguegroove/
 * fingerjoint/scotia/cove/bead/roundover/core-box
 * bit is never silently substituted, and with
 * neither matching, the edge is named
 * halflap_not_flown and its census artifacts
 * stand. Tool data is NEVER invented. */
export interface HalflapFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_height_mm?: number;
  lower_thickness_mm?: number;
  upper_thickness_mm?: number;
  lower_length_mm?: number;
  upper_length_mm?: number;
}

/** Modeled rabbet edge joint fly
 * (v428rabbetedge): opt-in only — absent/false
 * = prior classification byte-identical (top rabbet
 * reads as an unnamed pocket, bottom rabbet as manual
 * second-side work, mating clearance unmeasured).
 * fly=true asks the classifier to measure each
 * modeled rabbet edge (span/terminations,
 * width/remaining/depth, board height, shoulder
 * position, mating clearance when a top + bottom
 * pair measure on the part, face top/bottom) from
 * the solid and fly it in one contour pass with a
 * recorded rabbet bit set whose joint form
 * matches the measured joint: name it here (dia_mm
 * + profile_height_mm + top_remaining_mm +
 * bottom_remaining_mm + top_width_mm +
 * bottom_width_mm together) or record a rabbet
 * bit set in the tool crib; a halflap/tonguegroove/
 * fingerjoint/scotia/cove/bead/roundover/core-box
 * bit is never silently substituted, and with
 * neither matching, the edge is named
 * rabbet_not_flown and its census artifacts
 * stand. Tool data is NEVER invented. */
export interface RabbetFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_height_mm?: number;
  top_remaining_mm?: number;
  bottom_remaining_mm?: number;
  top_width_mm?: number;
  bottom_width_mm?: number;
}

/** Modeled bridle (open mortise-tenon) edge joint
 * fly (v428bridleedge): opt-in only — absent/false
 * = prior classification byte-identical (tenon
 * reads as unnamed pockets + second-side work,
 * mortise as manual undercut work, mating
 * clearance unmeasured). fly=true asks the
 * classifier to measure each modeled bridle edge
 * (segment span/terminations, tenon length/mortise
 * depth, tenon thickness/mortise channel width,
 * cheek/lip thickness, centre offset, corner
 * radius, board height, mating clearance when a
 * tenon + mortise pair measure on the part, face
 * top/bottom) from the solid and fly it in
 * contour loops with a recorded bridle bit set
 * whose joint form matches the measured joint:
 * name it here (dia_mm + profile_height_mm +
 * tenon_thickness_mm + mortise_width_mm +
 * tenon_length_mm + mortise_depth_mm +
 * tenon_segment_mm + mortise_segment_mm +
 * corner_radius_mm together) or record a bridle
 * bit set in the tool crib; a tonguegroove/
 * fingerjoint/halflap/scotia/cove/bead/roundover/
 * core-box bit is never silently substituted, and
 * with neither matching, the edge is named
 * bridle_not_flown and its census artifacts
 * stand. Tool data is NEVER invented. */
export interface BridleFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_height_mm?: number;
  tenon_thickness_mm?: number;
  mortise_width_mm?: number;
  tenon_length_mm?: number;
  mortise_depth_mm?: number;
  tenon_segment_mm?: number;
  mortise_segment_mm?: number;
  corner_radius_mm?: number;
}

/** Modeled bead edge fly (v428beadedge): opt-in only —
 * absent/false = prior classification byte-identical
 * (the bead reads as a rebate pocket + post-process
 * fillets and is unnamed post work). fly=true asks the
 * classifier to measure each modeled bead edge
 * (span/terminations, profile width/height, bead
 * radius + centre, quirk radius + centre when
 * modeled, face) from the solid and fly it in one
 * contour pass with a recorded bead bit whose profile
 * matches the measured bead: name it here (dia_mm +
 * profile_width_mm + profile_height_mm +
 * bead_radius_mm + quirk_radius_mm together,
 * quirk_radius_mm 0 for a plain bead bit) or record a
 * bead bit in the tool crib; a
 * roundover/cove/ogee/core-box bit is never silently
 * substituted, and with neither matching, the edge is
 * named bead_not_flown and its census artifacts stand.
 * Tool data is NEVER invented. */
export interface BeadFlyConfig {
  fly: boolean;
  dia_mm?: number;
  profile_width_mm?: number;
  profile_height_mm?: number;
  bead_radius_mm?: number;
  quirk_radius_mm?: number;
}

/** Stock-zero probe cycle (v428stockprobe, PRa): opt-in
 * configuration for the generated Masso probe program that
 * zeroes G54 on the sheet corner/top. Every dimension is
 * named by the human/agent — there are NO defaults for probe
 * hardware: stylus_radius_mm / plate_thickness_mm / feed /
 * approach / search / retract / safe height / touch points
 * must all be stated for the axes probed, or validation
 * refuses by name. kind "touch_plate" probes Z only (a plate
 * edge needs plate-edge dims this model does not carry);
 * kind "stylus" may probe any axes. corner names the sheet
 * corner whose two edges the x/y touches find; z_zero is the
 * frame the cycle is written for (a mismatch with the job's
 * frame refuses at post time); work_offset must be "G54"
 * (the offset the cutting post emits); offset_update names
 * how the compensated DRO value is written after a confirmed
 * touch — "g10_l20_1" (labelled UNPROVEN in the program: the
 * L20.1 write-Working-DRO form is reported buggy on MASSO
 * v5.13) or "operator_dro" (M0 prompt, operator sets the DRO
 * by hand). Absent/false = no probe program, byte-identical
 * outputs. */
export interface StockProbeConfig {
  kind: "stylus" | "touch_plate";
  axes: ("x" | "y" | "z")[];
  corner: "lower_left" | "lower_right" | "upper_left" | "upper_right";
  z_zero: ZZero;
  work_offset: "G54";
  offset_update: "g10_l20_1" | "operator_dro";
  /** Probing feed (G38.2 F word), mm/min. */
  feed_mm_min: number;
  /** Gap between stylus surface / probe tip and the expected
   * surface where the probing move starts, mm. */
  approach_mm: number;
  /** Overtravel past the expected surface if no contact
   * trips, mm — the missed-probe travel bound. */
  search_mm: number;
  /** Back-off distance after a confirmed touch, mm. */
  retract_mm: number;
  /** Safe retract height above the stock top, mm. */
  safe_z_mm: number;
  /** x/y axes: distance along each edge from the corner to
   * the touch point, mm (keeps the stylus off the corner). */
  touch_inset_mm?: number;
  /** x/y axes: probe tip height below the stock top for the
   * edge touches, mm (must stay above the bed). */
  edge_touch_below_top_mm?: number;
  /** x/y axes: stylus ball radius, mm — the XY compensation. */
  stylus_radius_mm?: number;
  /** z axis: touch-plate thickness on the stock top, mm
   * (0 = stylus tip directly on the stock top) — the Z
   * compensation. */
  plate_thickness_mm?: number;
  /** z axis: [x, y] of the Z touch on the stock top, mm in
   * sheet coordinates. */
  z_touch_mm?: [number, number];
}

/** Flip re-register probe opt-in (v428flipprobe, PRb): after
 * flipping a two-sided sheet onto its dowels/fence, probe the
 * stock edges in the mirrored side-B frame and verify the
 * readings against the flip-registration datum before cutting
 * side B. The probe hardware is stock_probe's (kind/feed/
 * approach/search/retract/safe_z/stylus dims — never invented,
 * never duplicated here); this config names only the
 * registration tolerance the operator confirms at each M0
 * gate. Absent/false = no re-register program, byte-identical
 * outputs (and PRa's two-sided stock_probe refusal stands). */
export interface FlipProbeConfig {
  /** Acceptable |reading - expected| at each touch, mm. Must
   * be > 0 and below the probe's approach/search travel
   * (checked at post time) so an out-of-tolerance sheet is
   * still approachable and trips inside the search bound. */
  tolerance_mm: number;
}

/** A T-track slot: one straight slot along one bed axis. The
 * `at_*_mm` coordinate is the slot's fixed position; the
 * `from_*_mm` / `to_*_mm` pair is its run. A slot whose
 * placeholder flag is set is NOT a measurement — guides refuse
 * to run on a placeholder machine (t_track_placeholder). */
export interface MachineSlot {
  axis: "x" | "y";
  at_x_mm?: number;
  at_y_mm?: number;
  from_x_mm?: number;
  to_x_mm?: number;
  from_y_mm?: number;
  to_y_mm?: number;
  placeholder?: boolean;
  comment?: string;
}

/** The machine's T-track grid. */
export interface TTrack {
  placeholder: boolean;
  slot_width_mm: number;
  slots: MachineSlot[];
  comment?: string;
}

/** The home's machine.json (mldxf_config.py load_machine). The
 * bed is the Onefinity Elite Foreman, 1222.4 x 1222.4 mm, until
 * the user records another machine. */
export interface Machine {
  /** File-format version (any integer >= 1 — mldxf_config.py
   * require_version); the loader carries the file's version. */
  version: number;
  id: string;
  name: string;
  /** Controller family: "masso" (Onefinity Elite) or "grbl". */
  controller: string;
  bed: { width_mm: number; depth_mm: number };
  t_track: TTrack;
  /** Default post id (e.g. "masso-mm"); the job records the post
   * actually used per G-code file. */
  post_processor: string;
  default_material: string | null;
}

/** How a clamp holds the sheet — see ClampContactType in
 * config.ts (clamps are config; the job reuses the type). */
export type ClampMethod = "t_track_clamp" | "tape" | "glue" | "screw" | "pin";

/** One entry in the home's clamps.json library (mldxf_config.py
 * _validate_clamp). count 0 entries are templates, not owned
 * clamps — guides count only slot-mounted (t_track: true) entries
 * with count > 0. A hold-down force that is unknown is unmeasured,
 * not small: guides report what the worst cut demands and leave
 * the verdict unproven. */
export interface ClampEntry {
  id: string;
  method: ClampMethod;
  /** Contact type; a t_track_clamp is top_down unless recorded
   * otherwise. Tape/glue/screw entries carry no type. */
  type?: ClampContactType;
  count: number;
  footprint_mm: [number, number];
  keep_out_mm: number;
  t_track: boolean;
  /** Rated hold-down force in N, from the clamp's spec or a
   * measured pull test — the clamps.json / UI key
   * (`hold_force_n`, config-validate CLAMP_KEYS). Null/absent
   * = unrated = unproven. */
  hold_force_n?: number | null;
  /** Legacy lib alias for `hold_force_n`
   * (v428clampbalancewarn): guides honoured only this key
   * while config recorded `hold_force_n`, so a recorded
   * rating never reached the balance. Still honoured for
   * direct library callers; the recorded `hold_force_n`
   * wins when both are present. */
  hold_down_force_n?: number | null;
  /** Rated lateral capacity in N (pins, edge-push). Null/absent =
   * unrated. */
  lateral_capacity_n?: number | null;
  /** Friction coefficient override for this clamp (default 0.2). */
  friction_mu?: number | null;
  notes?: string;
}

/** The home's clamps.json file. */
export interface ClampsFile {
  /** File-format version (any integer >= 1 — mldxf_config.py
   * require_version); the loader carries the file's version. */
  version: number;
  clamps: ClampEntry[];
}

/** The home's preferences.json (mldxf_config.py
 * _validate_preferences). Only the keys below affect anything;
 * anything else in the file is provenance. units must be "mm"
 * when present; inventory_mode must be "advisory" when present;
 * vcarve.z_zero supplies the Z-zero fallback. */
export interface Preferences {
  units?: "mm";
  inventory_mode?: "advisory";
  /** The sheet's grain direction (V4.21a) — validated and
   * carried for the snapshot, like the non-z_zero vcarve
   * keys; only the --config file's value is read by the
   * pipeline (grain is per sheet, not per shop). */
  grain_direction?: GrainDirection | null;
  /** Per-part grain constraint (v428grainconstraint) —
   * validated and carried for the snapshot, like
   * grain_direction; only the --config file's value is read
   * by the pipeline (grain is per job, not per shop). */
  part_grain?: Record<string, PartGrain>;
  /** True-shape nesting (v428trueshapenest, default
   * adjudication v428nestdefault): absent = polygon nesting
   * adjudicated against shelf by default on multi-part jobs
   * (never silently worse; no-win jobs stay byte-identical
   * shelf, no record); true = opt-in adjudication with the
   * record always carried; false = shelf/bbox packing,
   * silent and byte-identical. */
  true_shape_nesting?: boolean;
  /** Stock-zero probe opt-in (v428stockprobe): absent/false
   * = no probe program (byte-identical outputs); an object
   * opts in with every probe dimension named. Home
   * preferences may carry the shop's probe; the --config
   * file wins, explicit false turns it off. */
  stock_probe?: StockProbeConfig | false;
  /** Flip re-register probe opt-in (v428flipprobe): absent/
   * false = no side-B re-register program (byte-identical);
   * an object names the registration tolerance. Home
   * preferences may carry it; the --config file wins,
   * explicit false turns it off. */
  flip_probe?: FlipProbeConfig | false;
  /** Boundary-controlled finish raster opt-in
   * (v428boundaryraster): absent/false = whole-UV-patch
   * ball-nose raster byte-identical; true = classifier
   * derives the classified trim boundary and the raster
   * segments to it (never silently clipping required
   * coverage). */
  finish_boundary_raster?: boolean;
  /** Constant-scallop finish opt-in (v428scallop):
   * absent/false = fixed-stepover ball-nose raster
   * byte-identical; a number names the scallop-height
   * target (mm, [0.001, 0.5]) the raster's row spacing
   * adapts to against local surface curvature. Home
   * preferences may carry the shop target; the --config
   * file wins, explicit false turns it off. */
  finish_constant_scallop_mm?: number | false;
  /** The per-layer cut direction (F11): "climb" (the
   * generator's convention) or "conventional" (every loop
   * the other way round). Validated and carried for the
   * snapshot, like grain_direction; only the --config file's
   * value is read by the pipeline (the direction is per job,
   * not per shop). Null/absent = unconfigured = climb by
   * default, with no key emitted anywhere. */
  cut_direction?: CutDirection | null;
  /** The vcarve section (mldxf_config.py _VCARVE_KEYS): the
   * gadget mode, whether the material thickness comes from
   * the STEP, the VCarve post-processor name, and the Z-zero.
   * z_zero supplies the Z-zero fallback and detect the
   * v-carve detection opt-out (v428vcarvedetect);
   * the rest are validated and carried for the snapshot. */
  vcarve?: {
    gadget_mode?: "full" | "check" | "dxf" | "manifest";
    material_thickness_from_step?: boolean;
    post_processor?: string;
    z_zero?: ZZero;
    /** V-carve detection opt-out (v428vcarvedetect): absent/
     * true = the classifier proposes a VCARVE layer for a
     * tapered-wall pocket whose walls match a sane V-bit
     * (named vcarve_detected flag); false restores the prior
     * classification byte-identical. */
    detect?: boolean;
    /** V-carve inlay pair (v428inlaypair): absent/false =
     * no pairing (plain VCARVE layer, byte-identical); an
     * object opts in with named glue gap / start depth /
     * plug stock — the classifier emits female + male
     * layers with an inlay_pair flag. */
    inlay?: InlayPairConfig | false;
  };
  /** Modeled edge chamfer fly opt-in (v428chamferdetect):
   * absent/false = prior classification byte-identical;
   * {fly:true} detects + flies with a config/crib V-bit. */
  chamfer?: ChamferFlyConfig | false;
  /** Modeled hole countersink fly opt-in
   * (v428countersinkfly): absent/false = prior
   * classification byte-identical; {fly:true} detects +
   * flies with a config/crib V-bit. */
  countersink?: CountersinkFlyConfig | false;
  /** Modeled top outer-edge roundover fly opt-in
   * (v428roundoverfly): absent/false = prior
   * classification byte-identical; {fly:true} detects +
   * flies with a config/crib ball-nose. */
  roundover?: RoundoverFlyConfig | false;
  /** Dogbone/T-bone inside-corner relief opt-in
   * (v428dogbonerelief): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * inside corners + flies relief with the planned tool. */
  dogbone_relief?: DogboneReliefConfig | false;
  /** Internal thread milling opt-in
   * (v428threadmilling): absent/false = prior
   * classification byte-identical; {fly:true, thread}
   * censuses tap-drill holes + flies with a config/crib
   * thread mill. */
  thread_milling?: ThreadMillingConfig | false;
  /** Modeled engraving groove fly opt-in
   * (v428engraving): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * groove strokes + flies them with a recorded tool. */
  engraving?: EngravingFlyConfig | false;
  /** Modeled keyhole slot fly opt-in
   * (v428keyholeslot): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib keyhole bit. */
  keyhole?: KeyholeFlyConfig | false;
  /** Modeled T-slot groove fly opt-in
   * (v428tslotgroove): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib T-slot bit. */
  tslot?: TslotFlyConfig | false;
  /** Modeled dovetail groove fly opt-in
   * (v428dovetailgroove): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib dovetail bit. */
  dovetail?: DovetailFlyConfig | false;
  /** Modeled fluting groove fly opt-in
   * (v428flutinggroove): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib core-box bit. */
  fluting?: FlutingFlyConfig | false;
  /** Modeled dado groove fly opt-in (v428dadoedge):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies with
   * a config/crib endmill. */
  dado?: DadoFlyConfig | false;
  /** Modeled closed mortise fly opt-in
   * (v428mortiseedge): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib endmill. */
  mortise?: MortiseFlyConfig | false;
  /** Modeled tenon fly opt-in (v428tenonedge):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies each
   * cheek with a config/crib endmill. */
  tenon?: TenonFlyConfig | false;
  /** Modeled closed biscuit fly opt-in
   * (v428biscuitslot): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib endmill. */
  biscuit?: BiscuitFlyConfig | false;
  /** Modeled pocket-screw slot fly opt-in
   * (v428pocketscrew): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib endmill. */
  pocketscrew?: PocketScrewFlyConfig | false;
  /** Modeled hinge cup fly opt-in (v428hingecup):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies with
   * a config/crib endmill. */
  hingecup?: HingecupFlyConfig | false;
  camlock?: CamlockFlyConfig | false;
  /** Modeled shelf-pin fly opt-in (v428shelfpin):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies with
   * a config/crib exact-dia tool. */
  shelfpin?: ShelfpinFlyConfig | false;
  /** Modeled fold V-groove fly opt-in
   * (v428foldvgroove): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib V-bit. */
  foldvgroove?: FoldvgrooveFlyConfig | false;
  /** Modeled vent slot fly opt-in (v428ventslot):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies with
   * a config/crib endmill no wider than the slot. */
  ventslot?: VentslotFlyConfig | false;
  /** Modeled O-ring groove fly opt-in
   * (v428orringgroove): absent/false = prior
   * classification byte-identical; {fly:true} measures
   * + flies with a config/crib endmill no wider than
   * the groove width. */
  orringgroove?: OrringgrooveFlyConfig | false;
  /** Modeled kerf-bend fly opt-in (v428kerfbend):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies with
   * a config/crib endmill no wider than the slot. */
  kerfbend?: KerfbendFlyConfig | false;
  /** Common-line shared-edge fly opt-in
   * (v428commonline): absent/false = prior layout
   * byte-identical; {fly:true} packs an eligible pair
   * at one kerf and flies the shared edge once. */
  commonline?: CommonlineFlyConfig | false;
  /** Modeled pencil trace fly opt-in
   * (v428penciltrace): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + traces with a config/crib ball-nose
   * fitting the fillet. */
  penciltrace?: PenciltraceFlyConfig | false;
  /** Modeled waterline fly opt-in (v428waterline):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + waterlines
   * with a config/crib ball-nose fitting the floor. */
  waterline?: WaterlineFlyConfig | false;
  /** Modeled flowline fly opt-in (v428flowline):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flowlines
   * with a config/crib ball-nose fitting the radius. */
  flowline?: FlowlineFlyConfig | false;
  /** Measured peck drill fly opt-in (v428peckdrill):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies deep
   * holes with a config/crib drill. */
  peckdrill?: PeckdrillFlyConfig | false;
  /** Spot drill fly opt-in (v428spotdrill):
   * absent/false = prior classification
   * byte-identical; {fly:true} spots each eligible
   * hole before its drill with a config/crib spot
   * drill. */
  spotdrill?: SpotdrillFlyConfig | false;
  /** Reamer finish fly opt-in (v428reamerfinish):
   * absent/false = prior classification
   * byte-identical; {fly:true} drills undersize +
   * reams each eligible hole with a config/crib
   * reamer. */
  reamerfinish?: ReamerfinishFlyConfig | false;
  /** Rigid tapping fly opt-in (v428rigidtapping):
   * absent/false = prior classification
   * byte-identical; {fly:true, thread} rigid-taps
   * each tap-drill hole with a config/crib tap. */
  rigidtapping?: RigidtappingFlyConfig | false;
  /** Helical bore fly opt-in (v428helicalbore):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies
   * precision bores with a config/crib endmill. */
  helicalbore?: HelicalboreFlyConfig | false;
  /** Trochoidal slot fly opt-in (v428trochoidalslot):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies narrow
   * slots with a config/crib endmill. */
  trochoidalslot?: TrochoidalslotFlyConfig | false;
  /** Ramp entry fly opt-in (v428rampentry):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies
   * blind pockets with a config/crib endmill at a
   * recorded ramp angle. */
  rampentry?: RampentryFlyConfig | false;
  /** Plunge roughing fly opt-in
   * (v428plungeroughing): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + plunge-roughs deep pockets with a
   * config/crib endmill. */
  plungeroughing?: PlungeroughingFlyConfig | false;
  /** Spiral finish fly opt-in (v428spiralfinish):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies
   * circular pocket floors with a config/crib
   * ball-nose or endmill at a recorded stepover. */
  spiralfinish?: SpiralfinishFlyConfig | false;
  /** Flatland finish fly opt-in (v428flatlandfinish):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies
   * terraced flats with a config/crib ball-nose or
   * endmill at a recorded stepover. */
  flatlandfinish?: FlatlandfinishFlyConfig | false;
  /** Profile lead-in/out fly opt-in (v428leadinout):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies
   * tangent lead arcs with a config/crib endmill. */
  leadinout?: LeadinoutFlyConfig | false;
  /** Onion-skin holding fly opt-in (v428onionskin):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies the
   * skin+sever profile with a config/crib endmill,
   * tabs replaced. */
  onionskin?: OnionskinFlyConfig | false;
  /** Modeled ogee edge fly opt-in (v428ogeeedge):
   * absent/false = prior classification byte-identical;
   * {fly:true} measures + flies with a config/crib
   * ogee bit. */
  ogee?: OgeeFlyConfig | false;
  /** Modeled cove edge fly opt-in (v428coveedge):
   * absent/false = prior classification byte-identical;
   * {fly:true} measures + flies with a config/crib
   * cove bit. */
  cove?: CoveFlyConfig | false;
  /** Modeled bead edge fly opt-in (v428beadedge):
   * absent/false = prior classification byte-identical;
   * {fly:true} measures + flies with a config/crib
   * bead bit. */
  bead?: BeadFlyConfig | false;
  /** Modeled thumbnail edge fly opt-in
   * (v428thumbnailedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib thumbnail
   * bit. */
  thumbnail?: ThumbnailFlyConfig | false;
  /** Modeled astragal edge fly opt-in
   * (v428astragaledge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib astragal
   * bit. */
  astragal?: AstragalFlyConfig | false;
  /** Modeled ovolo edge fly opt-in
   * (v428ovoloedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib ovolo
   * bit. */
  ovolo?: OvoloFlyConfig | false;
  /** Modeled scotia edge fly opt-in
   * (v428scotiaedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib scotia
   * bit. */
  scotia?: ScotiaFlyConfig | false;
  /** Modeled cavetto edge fly opt-in
   * (v428cavettoedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib cavetto
   * bit. */
  cavetto?: CavettoFlyConfig | false;
  /** Modeled tongue-and-groove joint fly opt-in
   * (v428tonguegrooveedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib
   * tonguegroove bit set. */
  tonguegroove?: TonguegrooveFlyConfig | false;
  /** Modeled finger/box joint fly opt-in
   * (v428fingerjointedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib
   * fingerjoint bit set. */
  fingerjoint?: FingerjointFlyConfig | false;
  /** Modeled half-lap joint fly opt-in
   * (v428halflapedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib halflap
   * bit set. */
  halflap?: HalflapFlyConfig | false;
  /** Modeled rabbet joint fly opt-in
   * (v428rabbetedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib rabbet
   * bit set. */
  rabbet?: RabbetFlyConfig | false;
  /** Modeled bridle joint fly opt-in
   * (v428bridleedge): absent/false = prior
   * classification byte-identical; {fly:true}
   * measures + flies with a config/crib bridle
   * bit set. */
  bridle?: BridleFlyConfig | false;
}

/** Orientation-search penalty weights (config.example.json). */
export interface OrientationPenalties {
  flip: number;
  hole_not_from_top: number;
  no_plan: number;
  pocket_not_from_top: number;
  post_cnc_3d: number;
  post_decision_needed: number;
  post_drill_press: number;
  post_hand_router: number;
  post_router_table: number;
}

/** Tabs on a profile cut (config.example.json toolplan.tabs).
 * A config file may give a partial dict — the planner merges
 * it over the defaults (toolplan.py settings()). */
export interface ToolplanTabs {
  enabled: boolean;
  count: number;
  length_mm: number;
  thickness_mm: number;
}

/** The planner's tunables (config.example.json toolplan).
 * The optional fields are the V4.5 additions the planner
 * reads (toolplan.py settings()); absent means the Python
 * DEFAULTS apply — the planner resolves them, the config
 * does not carry defaults. max_endmill_ratio / floor are
 * nullable: null disables the tool-size cap (Python's
 * st.get returns None). Known V4.7 gaps (do not expand
 * here): no max_drill_mm, no post_method_overrides. */
export interface ToolplanConfig {
  feed_mm_s: number | null;
  finish_allowance_mm: number;
  finish_corners: boolean;
  max_corner_radius_mm: number | null;
  max_plans: number;
  plunge_mm_s: number | null;
  spindle_rpm: number;
  standard_endmills_in: number[];
  standard_endmills_mm: number[];
  stepdown_mm?: number;
  stepover_pct?: number;
  tool_change_seconds?: number;
  max_overcut_mm_per_side?: number;
  tabs?: Partial<ToolplanTabs>;
  max_endmill_ratio?: number | null;
  max_endmill_floor_mm?: number | null;
  /** V4.15: the ball-nose diameter for sculpted-surface finishing (mm, default 6.35). */
  ball_nose_dia_mm?: number;
  /** V4.15: the target scallop height for the finish raster (mm, default 0.01). */
  ball_nose_scallop_mm?: number;
  /** V4.21d: the flute direction the through-cut (profile) tools carry — "compression"
   * is the through-cut bit for plywood (clean faces top and bottom). Null / absent means
   * a plain endmill (the default — plans are unchanged). The planner swaps the profile
   * layers' tool for the fluted variant of the chosen diameter; pockets keep plain
   * endmills. Feeds/speeds do not model grain, so the flute changes which tool cuts,
   * never the estimate. */
  through_cut_flute?: FluteDirection | null;
  /** Per-tool config overrides (v428toolcrib): tool id ->
   * feeds/stepdown/stepover_pct, winning over the tool crib
   * and the global values above. The id must name a crib or
   * default-crib tool (tool_crib_unknown_tool otherwise). */
  tool_overrides?: Record<string, ToolOverride>;
  /** Global holder/shank override (v428holdercollision):
   * holder dia + exposed length (tip to holder face) for
   * every tool, winning over crib holder dims and losing to
   * a per-tool override's holder. Null/absent = crib holder
   * or the labelled default-unproven holder. */
  holder?: HolderDims | null;
  /** Material class for feeds/speeds derivation
   * (v428feedsspeeds): softwood/hardwood/ply/mdf/acrylic.
   * Null/absent = no derivation, planner-default feeds
   * (byte-identical plans). Unknown class refuses by name. */
  material_class?: MaterialClass | null;
  /** Recorded chiploads by material class (mm/tooth at
   * 6.35 mm), replacing the labelled default table; null
   * explicitly removes a class's chipload (derivation then
   * refuses feeds_speeds_missing_chipload). */
  /** Adaptive (constant-engagement morph) pocket clearing
   * (v428adaptiveclear): flies the outside-in morph spiral
   * on eligible pocket rough/endmill layers instead of
   * concentric offset rings. Default ON (absent = true)
   * since v428adaptivedefault: bench adjudication measured
   * container pocket max engagement 145 -> 85 deg flown at
   * stepover engagement, plan cutting +0.35..+3.17% across
   * the five bench pocket jobs, no sim gouge/failed-probe
   * regression (lib/app/adaptive_default.test.ts). Explicit
   * false = conventional rings, byte-identical to the ADa
   * flag-off plans. Ineligible loops fall back to
   * conventional rings by name in the toolpath entry notes,
   * never silently. */
  adaptive_clearing?: boolean;
  /** Radial engagement bound for adaptive clearing (mm):
   * the morph spiral's turn pitch. Null/absent = the tool's
   * stepover. Must be > 0 and <= tool dia (generator refuses
   * adaptive_engagement_invalid otherwise). Smaller bounds
   * engagement further at proportional path/time cost. */
  adaptive_engagement_mm?: number | null;
  /** Chip-thinning feed-up cap (v428chipthinning, ADc):
   * adaptive morph segments after the entry ramp fly at
   * feed x chipThinningFeedFactor(engagement, dia), clamped
   * to this multiplier (default x2) and to machine_limits
   * max_feed_mm_s when configured. 1 = feed-up off
   * (byte-identical adaptive). Must be >= 1; the config
   * validator and generator refuse a hostile cap by name. */
  adaptive_feed_up_max?: number | null;
  /** Rest-machining corners (v428restcorners, REa; default
   * adjudicated v428restdefault, REb): tri-state. True:
   * the planner derives each pocket's corner residual
   * (the analytic stock_extra wedge) and emits a
   * smaller-tool rest finish pass in the base assignment
   * only where the residual exceeds rest_threshold_mm3,
   * with leftover before/after on the plan layer;
   * unfittable regions are named NOT FLOWN. Absent (the
   * default): no pass flies — flying by default measured
   * +3.1..+98% total where it fires across the bench/brep
   * jobs (machined/eight_parts chosen plans fly no rest
   * pass at all, tool shrink instead; eight_parts P07
   * residual worsens), so the planner instead measures
   * each pocket's final-tool residual and names any over
   * threshold rest NOT FLOWN (rest_not_enabled, enable
   * hint) on the plan + layer note, seconds/tools/motion
   * unchanged. False: silent, plans byte-identical to
   * pre-REa conventional. Full table:
   * lib/app/rest_default.test.ts. */
  rest_machining?: boolean;
  /** Named rest threshold (mm3 of corner residual): a rest
   * pass flies (true) or a leftover is named (absent)
   * only where the derived residual exceeds this.
   * Absent/null = 25. Must be > 0. A threshold alone rides
   * the absent-key report; it does not fly a pass. */
  rest_threshold_mm3?: number | null;
  chipload_mm?: ChiploadOverrides;
  /** Machine limits the derivation clamps to (named clamps);
   * absent fields keep the Foreman defaults. */
  machine_limits?: Partial<MachineLimits>;
  /** Internal provenance (v428toolcrib): the toolplan keys
   * the config file actually set, recorded by resolveConfig
   * so crib resolution can tell an explicit config
   * spindle/stepdown/stepover (wins over crib) from a merged
   * code default (crib wins). Absent on a hand-built cfg:
   * every key present counts as explicit. Never written to
   * a config file (validateToolplan rejects it there). */
  explicit_keys?: string[];
}

/** The --config file (mldxf_config.py). Every field is optional:
 * absent means "code default". The file is JSON; a missing file
 * is config_file_not_found. */
export interface RunConfig {
  clamp_margin_mm?: number;
  material?: string | null;
  /** The sheet's grain direction (V4.21a) — "x" | "y", or
   * null/absent when the sheet's grain is not recorded.
   * User-supplied per sheet in the --config file. */
  grain_direction?: GrainDirection | null;
  /** Per-part grain constraint (v428grainconstraint):
   * pattern -> "x" | "y" | "none". User-supplied per job in
   * the --config file; absent = layout rotates freely. */
  part_grain?: Record<string, PartGrain>;
  /** True-shape nesting (v428trueshapenest /
   * v428nestdefault), same tri-state shape as
   * Preferences.true_shape_nesting. */
  true_shape_nesting?: boolean;
  /** Stock-zero probe opt-in (v428stockprobe), same shape
   * as Preferences.stock_probe. */
  stock_probe?: StockProbeConfig | false;
  /** Flip re-register probe opt-in (v428flipprobe), same
   * shape as Preferences.flip_probe. */
  flip_probe?: FlipProbeConfig | false;
  /** Boundary-controlled finish raster opt-in
   * (v428boundaryraster), same shape as
   * Preferences.finish_boundary_raster. */
  finish_boundary_raster?: boolean;
  /** Constant-scallop finish opt-in (v428scallop), same
   * shape as Preferences.finish_constant_scallop_mm. */
  finish_constant_scallop_mm?: number | false;
  /** The per-layer cut direction (F11) — "climb" |
   * "conventional", or null/absent when unconfigured (climb
   * by default, with no key emitted). User-supplied per job
   * in the --config file; the planner carries it onto every
   * plan layer it emits. */
  cut_direction?: CutDirection | null;
  min_tool_mm?: number;
  only?: string | null;
  orientation_penalties?: Partial<OrientationPenalties>;
  orientation_tie_minutes?: number;
  pin_clearance_mm?: number;
  pin_diameter_mm?: number;
  tol_mm?: number;
  toolplan?: Partial<ToolplanConfig>;
  /** Two-sided job (registration pins reserved) — the
   * config file's value, below parts.json's. */
  two_sided?: boolean;
  /** The vcarve section (same shape as Preferences.vcarve):
   * z_zero is read for the z_zero precedence and detect for
   * the v-carve detection opt-out (v428vcarvedetect); the
   * rest are validated and carried for the snapshot. */
  vcarve?: {
    gadget_mode?: "full" | "check" | "dxf" | "manifest";
    material_thickness_from_step?: boolean;
    post_processor?: string;
    z_zero?: ZZero;
    /** V-carve detection opt-out (v428vcarvedetect), same
     * shape as Preferences.vcarve.detect. */
    detect?: boolean;
    /** V-carve inlay pair opt-in (v428inlaypair), same
     * shape as Preferences.vcarve.inlay. */
    inlay?: InlayPairConfig | false;
  };
  /** Modeled edge chamfer fly opt-in (v428chamferdetect),
   * same shape as Preferences.chamfer. */
  chamfer?: ChamferFlyConfig | false;
  /** Modeled hole countersink fly opt-in
   * (v428countersinkfly), same shape as
   * Preferences.countersink. */
  countersink?: CountersinkFlyConfig | false;
  /** Modeled top outer-edge roundover fly opt-in
   * (v428roundoverfly), same shape as
   * Preferences.roundover. */
  roundover?: RoundoverFlyConfig | false;
  /** Dogbone/T-bone inside-corner relief opt-in
   * (v428dogbonerelief), same shape as
   * Preferences.dogbone_relief. */
  dogbone_relief?: DogboneReliefConfig | false;
  /** Internal thread milling opt-in
   * (v428threadmilling), same shape as
   * Preferences.thread_milling. */
  thread_milling?: ThreadMillingConfig | false;
  /** Modeled engraving groove fly opt-in
   * (v428engraving), same shape as
   * Preferences.engraving. */
  engraving?: EngravingFlyConfig | false;
  /** Modeled keyhole slot fly opt-in
   * (v428keyholeslot), same shape as
   * Preferences.keyhole. */
  keyhole?: KeyholeFlyConfig | false;
  /** Modeled T-slot groove fly opt-in
   * (v428tslotgroove), same shape as
   * Preferences.tslot. */
  tslot?: TslotFlyConfig | false;
  /** Modeled dovetail groove fly opt-in
   * (v428dovetailgroove), same shape as
   * Preferences.dovetail. */
  dovetail?: DovetailFlyConfig | false;
  /** Modeled fluting groove fly opt-in
   * (v428flutinggroove), same shape as
   * Preferences.fluting. */
  fluting?: FlutingFlyConfig | false;
  /** Modeled dado groove fly opt-in (v428dadoedge),
   * same shape as Preferences.dado. */
  dado?: DadoFlyConfig | false;
  /** Modeled closed mortise fly opt-in
   * (v428mortiseedge), same shape as
   * Preferences.mortise. */
  mortise?: MortiseFlyConfig | false;
  /** Modeled tenon fly opt-in (v428tenonedge):
   * absent/false = prior classification
   * byte-identical; {fly:true} measures + flies each
   * cheek with a config/crib endmill. */
  tenon?: TenonFlyConfig | false;
  /** Modeled closed biscuit fly opt-in
   * (v428biscuitslot), same shape as
   * Preferences.biscuit. */
  biscuit?: BiscuitFlyConfig | false;
  /** Modeled pocket-screw slot fly opt-in
   * (v428pocketscrew), same shape as
   * Preferences.pocketscrew. */
  pocketscrew?: PocketScrewFlyConfig | false;
  /** Modeled hinge cup fly opt-in (v428hingecup),
   * same shape as Preferences.hingecup. */
  hingecup?: HingecupFlyConfig | false;
  camlock?: CamlockFlyConfig | false;
  /** Modeled shelf-pin fly opt-in (v428shelfpin),
   * same shape as Preferences.shelfpin. */
  shelfpin?: ShelfpinFlyConfig | false;
  /** Modeled fold V-groove fly opt-in
   * (v428foldvgroove), same shape as
   * Preferences.foldvgroove. */
  foldvgroove?: FoldvgrooveFlyConfig | false;
  /** Modeled vent slot fly opt-in (v428ventslot),
   * same shape as Preferences.ventslot. */
  ventslot?: VentslotFlyConfig | false;
  /** Modeled O-ring groove fly opt-in
   * (v428orringgroove), same shape as
   * Preferences.orringgroove. */
  orringgroove?: OrringgrooveFlyConfig | false;
  /** Modeled kerf-bend fly opt-in (v428kerfbend),
   * same shape as Preferences.kerfbend. */
  kerfbend?: KerfbendFlyConfig | false;
  /** Common-line shared-edge fly opt-in
   * (v428commonline), same shape as
   * Preferences.commonline. */
  commonline?: CommonlineFlyConfig | false;
  /** Modeled pencil trace fly opt-in
   * (v428penciltrace), same shape as
   * Preferences.penciltrace. */
  penciltrace?: PenciltraceFlyConfig | false;
  /** Modeled waterline fly opt-in (v428waterline),
   * same shape as Preferences.waterline. */
  waterline?: WaterlineFlyConfig | false;
  /** Modeled flowline fly opt-in (v428flowline),
   * same shape as Preferences.flowline. */
  flowline?: FlowlineFlyConfig | false;
  /** Measured peck drill fly opt-in (v428peckdrill),
   * same shape as Preferences.peckdrill. */
  peckdrill?: PeckdrillFlyConfig | false;
  /** Spot drill fly opt-in (v428spotdrill), same
   * shape as Preferences.spotdrill. */
  spotdrill?: SpotdrillFlyConfig | false;
  /** Reamer finish fly opt-in (v428reamerfinish):
   * absent/false = prior classification
   * byte-identical; {fly:true} drills undersize +
   * reams each eligible hole with a config/crib
   * reamer. */
  reamerfinish?: ReamerfinishFlyConfig | false;
  /** Rigid tapping fly opt-in (v428rigidtapping):
   * absent/false = prior classification
   * byte-identical; {fly:true, thread} rigid-taps
   * each tap-drill hole with a config/crib tap. */
  rigidtapping?: RigidtappingFlyConfig | false;
  /** Helical bore fly opt-in (v428helicalbore),
   * same shape as Preferences.helicalbore. */
  helicalbore?: HelicalboreFlyConfig | false;
  /** Trochoidal slot fly opt-in (v428trochoidalslot),
   * same shape as Preferences.trochoidalslot. */
  trochoidalslot?: TrochoidalslotFlyConfig | false;
  /** Ramp entry fly opt-in (v428rampentry),
   * same shape as Preferences.rampentry. */
  rampentry?: RampentryFlyConfig | false;
  /** Plunge roughing fly opt-in
   * (v428plungeroughing), same shape as
   * Preferences.plungeroughing. */
  plungeroughing?: PlungeroughingFlyConfig | false;
  /** Spiral finish fly opt-in (v428spiralfinish),
   * same shape as Preferences.spiralfinish. */
  spiralfinish?: SpiralfinishFlyConfig | false;
  /** Flatland finish fly opt-in (v428flatlandfinish),
   * same shape as Preferences.flatlandfinish. */
  flatlandfinish?: FlatlandfinishFlyConfig | false;
  /** Profile lead-in/out fly opt-in (v428leadinout),
   * same shape as Preferences.leadinout. */
  leadinout?: LeadinoutFlyConfig | false;
  /** Onion-skin holding fly opt-in (v428onionskin),
   * same shape as Preferences.onionskin. */
  onionskin?: OnionskinFlyConfig | false;
  /** Modeled ogee edge fly opt-in (v428ogeeedge),
   * same shape as Preferences.ogee. */
  ogee?: OgeeFlyConfig | false;
  /** Modeled cove edge fly opt-in (v428coveedge),
   * same shape as Preferences.cove. */
  cove?: CoveFlyConfig | false;
  /** Modeled bead edge fly opt-in (v428beadedge),
   * same shape as Preferences.bead. */
  bead?: BeadFlyConfig | false;
  /** Modeled thumbnail edge fly opt-in
   * (v428thumbnailedge), same shape as
   * Preferences.thumbnail. */
  thumbnail?: ThumbnailFlyConfig | false;
  /** Modeled astragal edge fly opt-in
   * (v428astragaledge), same shape as
   * Preferences.astragal. */
  astragal?: AstragalFlyConfig | false;
  /** Modeled ovolo edge fly opt-in
   * (v428ovoloedge), same shape as
   * Preferences.ovolo. */
  ovolo?: OvoloFlyConfig | false;
  /** Modeled scotia edge fly opt-in
   * (v428scotiaedge), same shape as
   * Preferences.scotia. */
  scotia?: ScotiaFlyConfig | false;
  /** Modeled cavetto edge fly opt-in
   * (v428cavettoedge), same shape as
   * Preferences.cavetto. */
  cavetto?: CavettoFlyConfig | false;
  /** Modeled tongue-and-groove joint fly opt-in
   * (v428tonguegrooveedge), same shape as
   * Preferences.tonguegroove. */
  tonguegroove?: TonguegrooveFlyConfig | false;
  /** Modeled finger/box joint fly opt-in
   * (v428fingerjointedge), same shape as
   * Preferences.fingerjoint. */
  fingerjoint?: FingerjointFlyConfig | false;
  /** Modeled half-lap joint fly opt-in
   * (v428halflapedge), same shape as
   * Preferences.halflap. */
  halflap?: HalflapFlyConfig | false;
  /** Modeled rabbet joint fly opt-in
   * (v428rabbetedge), same shape as
   * Preferences.rabbet. */
  rabbet?: RabbetFlyConfig | false;
  /** Modeled bridle joint fly opt-in
   * (v428bridleedge), same shape as
   * Preferences.bridle. */
  bridle?: BridleFlyConfig | false;
  web_min_mm?: number;
  /** Max drill diameter the search / classifier considers
   * (Python's config supports it; V4.7 resolves it — the
   * classifier defaulted to 20.0 before). */
  max_drill_mm?: number;
  /** Post-processing method overrides by feature key
   * (Python's config supports them; V4.7 resolves them). */
  post_method_overrides?: Record<string, string>;
  /** Stock size as [W, D, T] mm — the config-file alternative
   * to `material` (orient_search.py reads either). Validated
   * like preferences.json; resolveConfig converts it to the
   * "WxDxT" material string when `material` is absent. */
  stock_size_mm?: [number, number, number] | null;
}

/** The resolved (effective) config a stage runs with: code
 * defaults + the --config file + CLI flags, precedence applied.
 * Defaults: clamp_margin_mm 15 (V3, kerf-only edge inset — the
 * margin is clamp space, not tool padding), z_zero "top". A stage
 * never re-resolves precedence; it receives this. */
export interface ResolvedConfig {
  clamp_margin_mm: number;
  material: string | null;
  /** The sheet's grain direction (V4.21a), resolved from the
   * --config file; null when the sheet's grain is not
   * recorded. No default — a default grain would be wrong. */
  grain_direction: GrainDirection | null;
  /** Per-part grain constraint (v428grainconstraint),
   * resolved from the --config file only. Present only when
   * the file names it — absent carries no key and the
   * layout is byte-identical to unconstrained. */
  part_grain?: Record<string, PartGrain>;
  /** The per-layer cut direction (F11), resolved from the
   * --config file; null when unconfigured. The null is the
   * climb default in stored form: the builders read an
   * absent layer key as climb, so null emits no key anywhere
   * and a job without a configured direction is
   * byte-identical to before. */
  cut_direction: CutDirection | null;
  min_tool_mm: number;
  only: string | null;
  orientation_penalties: OrientationPenalties;
  orientation_tie_minutes: number;
  pin_clearance_mm: number;
  pin_diameter_mm: number;
  tol_mm: number;
  toolplan: ToolplanConfig;
  /** The tool crib the run plans from (v428toolcrib): the
   * home tools.json crib loaded by planConfig (default crib
   * when none recorded), or the snapshotted crib on a rerun.
   * Absent on a hand-built config: the default crib applies
   * in toolplanSettings. */
  tool_crib?: ToolCrib;
  /** Minimum remaining web between profile cuts (layout.py
   * web_min_mm, default 5). The clamp margin must be bigger
   * than this — the margin band is the web on the outside. */
  web_min_mm: number;
  z_zero: ZZero;
  /** Where the effective z_zero came from: "config file" |
   * "home preferences" | "default" (mldxf_config.py
   * effective_z_zero's literals). Recorded in the job. */
  z_zero_source: string;
  /** Max drill diameter the search / classifier considers
   * (default 20.0 — the search's default, never the config's
   * min-tool). Resolved by V4.7; the classifier-port doc
   * flagged its absence. */
  max_drill_mm: number;
  /** Post-processing method overrides by feature key
   * (default {}). Resolved by V4.7; the classifier-port doc
   * flagged its absence. */
  post_method_overrides: Record<string, string>;
  /** V-carve detection (v428vcarvedetect): absent/true =
   * detect (the classifier proposes VCARVE layers with a
   * vcarve_detected flag); false = opt out, prior
   * classification byte-identical. Set by resolveConfig only
   * when the config file / preferences name vcarve.detect,
   * so a run that never mentions it carries no new key. */
  vcarve_detect?: boolean;
  /** V-carve inlay pair (v428inlaypair): present only when
   * the config file / preferences opt in with a parameter
   * object — absent/false carries no key and the plain
   * classification is byte-identical. */
  vcarve_inlay?: InlayPairConfig;
  /** Modeled edge chamfer fly (v428chamferdetect): present
   * only when config/preferences opt in with fly=true —
   * absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  chamfer_fly?: ChamferFlyConfig;
  /** Modeled hole countersink fly (v428countersinkfly):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  countersink_fly?: CountersinkFlyConfig;
  /** Modeled top outer-edge roundover fly
   * (v428roundoverfly): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification is
   * byte-identical. Default stays OFF. */
  roundover_fly?: RoundoverFlyConfig;
  /** Dogbone/T-bone inside-corner relief
   * (v428dogbonerelief): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification/plan are
   * byte-identical. Default stays OFF (relief removes
   * material beyond the model). */
  dogbone_relief?: DogboneReliefConfig;
  /** Internal thread milling (v428threadmilling):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  thread_milling?: ThreadMillingConfig;
  /** Modeled engraving groove fly (v428engraving):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  engraving_fly?: EngravingFlyConfig;
  /** Modeled keyhole slot fly (v428keyholeslot):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  keyhole_fly?: KeyholeFlyConfig;
  /** Modeled T-slot groove fly (v428tslotgroove):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  tslot_fly?: TslotFlyConfig;
  /** Modeled dovetail groove fly (v428dovetailgroove):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  dovetail_fly?: DovetailFlyConfig;
  /** Modeled fluting groove fly (v428flutinggroove):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  fluting_fly?: FlutingFlyConfig;
  /** Modeled dado groove fly (v428dadoedge): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  dado_fly?: DadoFlyConfig;
  /** Modeled closed mortise fly (v428mortiseedge):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  mortise_fly?: MortiseFlyConfig;
  /** Modeled tenon fly (v428tenonedge): present only
   * when config/preferences opt in with fly=true —
   * absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  tenon_fly?: TenonFlyConfig;
  /** Modeled closed biscuit fly (v428biscuitslot):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  biscuit_fly?: BiscuitFlyConfig;
  /** Modeled pocket-screw slot fly (v428pocketscrew):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and classification
   * is byte-identical. Default stays OFF. */
  pocketscrew_fly?: PocketScrewFlyConfig;
  /** Modeled hinge cup fly (v428hingecup): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  hingecup_fly?: HingecupFlyConfig;
  camlock_fly?: CamlockFlyConfig;
  /** Modeled shelf-pin fly (v428shelfpin): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  shelfpin_fly?: ShelfpinFlyConfig;
  /** Modeled fold V-groove fly (v428foldvgroove):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  foldvgroove_fly?: FoldvgrooveFlyConfig;
  /** Modeled vent slot fly (v428ventslot): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  ventslot_fly?: VentslotFlyConfig;
  /** Modeled O-ring groove fly (v428orringgroove):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  orringgroove_fly?: OrringgrooveFlyConfig;
  /** Modeled kerf-bend fly (v428kerfbend): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  kerfbend_fly?: KerfbendFlyConfig;
  /** Common-line shared-edge fly (v428commonline):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and layout is
   * byte-identical. Default stays OFF. */
  commonline_fly?: CommonlineFlyConfig;
  /** Modeled pencil trace fly (v428penciltrace):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  penciltrace_fly?: PenciltraceFlyConfig;
  /** Modeled waterline fly (v428waterline): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default OFF. */
  waterline_fly?: WaterlineFlyConfig;
  /** Modeled flowline fly (v428flowline): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default OFF. */
  flowline_fly?: FlowlineFlyConfig;
  /** Measured peck drill fly (v428peckdrill): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  peckdrill_fly?: PeckdrillFlyConfig;
  /** Spot drill fly (v428spotdrill): present only
   * when config/preferences opt in with fly=true —
   * absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  spotdrill_fly?: SpotdrillFlyConfig;
  /** Reamer finish fly (v428reamerfinish): present
   * only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  reamerfinish_fly?: ReamerfinishFlyConfig;
  /** Rigid tapping fly (v428rigidtapping): present
   * only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  rigidtapping_fly?: RigidtappingFlyConfig;
  /** Helical bore fly (v428helicalbore): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  helicalbore_fly?: HelicalboreFlyConfig;
  /** Trochoidal slot fly (v428trochoidalslot): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  trochoidalslot_fly?: TrochoidalslotFlyConfig;
  /** Ramp entry fly (v428rampentry): present only
   * when config/preferences opt in with fly=true —
   * absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  rampentry_fly?: RampentryFlyConfig;
  /** Plunge roughing fly (v428plungeroughing):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default stays
   * OFF. */
  plungeroughing_fly?: PlungeroughingFlyConfig;
  /** Spiral finish fly (v428spiralfinish): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  spiralfinish_fly?: SpiralfinishFlyConfig;
  /** Flatland finish fly (v428flatlandfinish):
   * present only when config/preferences opt in
   * with fly=true — absent carries no key and
   * classification is byte-identical. Default
   * stays OFF. */
  flatlandfinish_fly?: FlatlandfinishFlyConfig;
  /** Profile lead-in/out fly (v428leadinout): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  leadinout_fly?: LeadinoutFlyConfig;
  /** Onion-skin holding fly (v428onionskin): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  onionskin_fly?: OnionskinFlyConfig;
  /** Modeled ogee edge fly (v428ogeeedge): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  ogee_fly?: OgeeFlyConfig;
  /** Modeled cove edge fly (v428coveedge): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  cove_fly?: CoveFlyConfig;
  /** Modeled bead edge fly (v428beadedge): present
   * only when config/preferences opt in with fly=true
   * — absent carries no key and classification is
   * byte-identical. Default stays OFF. */
  bead_fly?: BeadFlyConfig;
  /** Modeled thumbnail edge fly (v428thumbnailedge):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  thumbnail_fly?: ThumbnailFlyConfig;
  /** Modeled astragal edge fly (v428astragaledge):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  astragal_fly?: AstragalFlyConfig;
  /** Modeled ovolo edge fly (v428ovoloedge):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  ovolo_fly?: OvoloFlyConfig;
  /** Modeled scotia edge fly (v428scotiaedge):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  scotia_fly?: ScotiaFlyConfig;
  /** Modeled cavetto edge fly (v428cavettoedge):
   * present only when config/preferences opt in with
   * fly=true — absent carries no key and
   * classification is byte-identical. Default OFF. */
  cavetto_fly?: CavettoFlyConfig;
  /** Modeled tongue-and-groove joint fly
   * (v428tonguegrooveedge): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification is
   * byte-identical. Default OFF. */
  tonguegroove_fly?: TonguegrooveFlyConfig;
  /** Modeled finger/box joint fly
   * (v428fingerjointedge): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification is
   * byte-identical. Default OFF. */
  fingerjoint_fly?: FingerjointFlyConfig;
  /** Modeled half-lap joint fly
   * (v428halflapedge): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification is
   * byte-identical. Default OFF. */
  halflap_fly?: HalflapFlyConfig;
  /** Modeled rabbet joint fly
   * (v428rabbetedge): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification is
   * byte-identical. Default OFF. */
  rabbet_fly?: RabbetFlyConfig;
  /** Modeled bridle joint fly
   * (v428bridleedge): present only when
   * config/preferences opt in with fly=true — absent
   * carries no key and classification is
   * byte-identical. Default OFF. */
  bridle_fly?: BridleFlyConfig;
  /** True-shape nesting (v428trueshapenest, default
   * adjudication v428nestdefault): tri-state — true when
   * the config file / preferences opt in (adjudication
   * record always carried), false when either explicitly
   * opts out (shelf packing byte-identical, no record),
   * absent when neither names it (the planner adjudicates
   * nesting vs shelf by default on multi-part side-by-side
   * jobs; the record/flag ride only when nesting is
   * chosen, so single-part and no-win jobs stay
   * byte-identical to explicit false). NEc measured:
   * eight_parts yield 43.57 vs shelf 40.43% suggested
   * 540x110 vs 580x110 Plan A +1.9%; container/real/
   * kookabus/machined shelf stands unchanged. */
  true_shape_nesting?: boolean;
  /** Stock-zero probe (v428stockprobe): present only when
   * the config file / preferences opt in with a parameter
   * object — absent/false carries no key and no probe
   * program is posted (byte-identical outputs). */
  stock_probe?: StockProbeConfig;
  /** Flip re-register probe (v428flipprobe): present only
   * when opted in — absent/false carries no key, no program. */
  flip_probe?: FlipProbeConfig;
  /** Boundary-controlled finish raster (v428boundaryraster):
   * present (true) only when the config file / preferences
   * opt in — absent is the whole-patch raster
   * byte-identical, no boundary record. Default stays OFF. */
  finish_boundary_raster?: true;
  /** Constant-scallop finish (v428scallop): present (the
   * named target mm) only when the config file /
   * preferences opt in — absent is the fixed-stepover
   * raster byte-identical, no surface record. Default
   * stays OFF. */
  finish_constant_scallop_mm?: number;
}

/** The home directory layout (mldxf_config.py resolve_home /
 * init_home). Jobs live under <home>/jobs/; the four libraries
 * are files directly under the home. */
export interface HomePaths {
  home: string;
  jobsDir: string;
  machineFile: string;
  toolsFile: string;
  clampsFile: string;
  preferencesFile: string;
}
