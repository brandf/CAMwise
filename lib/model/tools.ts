// The tool model — one definition, consumed by generation,
// simulation, and posting alike (V4_SCOPE.md §3.2).
//
// A tool is profile data r(z): radius as a function of height
// above the tip, plus the parameters that define it (V3_SCOPE.md
// §5.3). The sim's hot loop only ever asks "at column (x, y), how
// low does this tool, on this move, cut?" and the answer comes from
// the profile, so a new tool type is new profile data, not a new
// engine. The model also carries the inverse h(r): the height of
// the cutting envelope above the tip at radius r.
//
// This file is the CANONICAL definition. The profile
// constructors (makeFlatEndmill, makeBallNose, makeVBit,
// makeBullNose, profileForPlanTool, toolTableFromPlan) moved here
// from ts/tools.ts in V4.10 — one definition, consumed by
// generation, simulation, and posting alike. Do not add a second
// definition elsewhere.
//
// Profiles (verified against ts/tools.ts):
//   flat endmill  r(z) = R for z >= 0 (flat tip: a disc at z = 0)
//   ball-nose     r(z) = sqrt(R^2 - (R-z)^2) for 0 <= z <= R, then R
//   V-bit         r(z) = z * tan(theta/2) (cone from a sharp tip)
//   bull-nose     r(z) = R - rc + sqrt(rc^2 - (rc-z)^2) for
//                 0 <= z <= rc, then R above (torus fillet)
// A bull-nose corner radius of 0 IS a flat endmill, and rc == R IS
// a ball-nose — one family, not three engines.
//
// A malformed tool record (missing/invalid dia, corner radius,
// angle, T-slot dims, unknown kind) refuses as the named
// `tool_invalid` (v426toolinvalidcode): it is a stored/hand-edited
// plan error (exit 1 / HTTP 400), not a generator bug
// (internal_error, exit 2 / 500). The refusal lives at this seam
// so every builder that reads the profile — pocket/profile
// today, the facing/bore/drill validation guards — and the sim
// (toolTableFromPlan) name it identically. Two throws stay plain
// (genuine internal): a tool absent from the chosen plan (plan
// inconsistency) and T-slot heightAt misuse (programming error).
import { CamwiseError } from "./errors.ts";
import {
  ogeeHeightAtOffsetMm, ogeeOffsetAtHeightMm,
  type OgeeEdgeRecord,
} from "./ogee_edge.ts";
import {
  coveHeightAtOffsetMm, coveOffsetAtHeightMm,
  type CoveEdgeRecord,
} from "./cove_edge.ts";
import {
  beadOffsetAtHeightMm, beadUpperHeightAtOffsetMm,
  type BeadEdgeRecord,
} from "./bead_edge.ts";
import {
  thumbnailHeightAtOffsetMm, thumbnailOffsetAtHeightMm,
  type ThumbnailEdgeRecord,
} from "./thumbnail_edge.ts";
import {
  astragalOffsetAtHeightMm, astragalUpperHeightAtOffsetMm,
  type AstragalEdgeRecord,
} from "./astragal_edge.ts";
import {
  ovoloOffsetAtHeightMm, ovoloUpperHeightAtOffsetMm,
  type OvoloEdgeRecord,
} from "./ovolo_edge.ts";
import {
  scotiaOffsetAtHeightMm, scotiaUpperHeightAtOffsetMm,
  type ScotiaEdgeRecord,
} from "./scotia_edge.ts";
import {
  cavettoOffsetAtHeightMm, cavettoUpperHeightAtOffsetMm,
  type CavettoEdgeRecord,
} from "./cavetto_edge.ts";
import {
  tonguegrooveOffsetAtHeightMm,
  tonguegrooveUpperHeightAtOffsetMm,
  type TonguegrooveEdgeRecord,
} from "./tonguegroove_edge.ts";
import {
  fingerjointOffsetAtHeightMm,
  fingerjointUpperHeightAtOffsetMm,
  type FingerjointEdgeRecord,
} from "./fingerjoint_edge.ts";
import {
  halflapOffsetAtHeightMm,
  halflapUpperHeightAtOffsetMm,
  type HalflapEdgeRecord,
} from "./halflap_edge.ts";
import {
  rabbetOffsetAtHeightMm,
  rabbetUpperHeightAtOffsetMm,
  type RabbetEdgeRecord,
} from "./rabbet_edge.ts";
import {
  bridleInVoidBandMm,
  bridleUpperHeightAtOffsetMm,
  type BridleEdgeRecord,
} from "./bridle_edge.ts";

export type ToolProfileKind = "flat" | "reamer" | "tap" | "ball-nose" | "v-bit" | "bull-nose" | "t-slot" | "radius-bit" | "thread-mill" | "dovetail" | "core-box" | "ogee" | "cove" | "bead" | "thumbnail" | "astragal" | "ovolo" | "scotia" | "cavetto" | "tonguegroove" | "fingerjoint" | "halflap" | "rabbet" | "bridle";

/** A tool profile: the data, plus the two functions the engines
 * call. r(h(r)) == r wherever the profile is defined. */
export interface ToolProfile {
  kind: ToolProfileKind;
  /** Tool diameter in mm (the envelope radius is diameter / 2). */
  diameterMm: number;
  /** V-bit included angle in degrees (v-bit only);
   * dovetail wall angle from vertical (dovetail). */
  angleDeg: number | null;
  /** Bull-nose corner radius in mm (bull-nose only). */
  cornerRadiusMm: number | null;
  /** Radius-bit form radius in mm (radius-bit only,
   * v428radiusbitroute). */
  formRadiusMm?: number | null;
  /** T-slot only: neck radius (the shank / slot width), mm. */
  neckRadiusMm?: number | null;
  /** T-slot only: head radius (the wide cutter), mm. */
  headRadiusMm?: number | null;
  /** T-slot only: head bottom height above the tip, mm. */
  headBottomMm?: number | null;
  /** T-slot only: head top height above the tip, mm.
   * Dovetail: cutter height above the tip. */
  headTopMm?: number | null;
  /** Bead only (v428beadedge): the measured form
   * shape, so the CPU interval sweep can apply both
   * removal bands (void above the bead + recess below
   * it) — heightAt alone is the upper envelope. */
  beadShape?: BeadProfileShape;
  astragalShape?: AstragalProfileShape;
  ovoloShape?: OvoloProfileShape;
  scotiaShape?: ScotiaProfileShape;
  cavettoShape?: CavettoProfileShape;
  tonguegrooveShape?: TonguegrooveProfileShape;
  fingerjointShape?: FingerjointProfileShape;
  halflapShape?: HalflapProfileShape;
  rabbetShape?: RabbetProfileShape;
  bridleShape?: BridleProfileShape;
  /** Envelope radius (diameter / 2), for the hot loop. */
  radiusMm: number;
  /** Radius of the tool at height z above the tip (mm). */
  radiusAt(z: number): number;
  /** Height of the cutting envelope above the tip at radius r (mm).
   * h(0) is 0 for every profile (the tip touches first). A column
   * at radius r from the tool axis is cut down to (tool tip Z) +
   * h(r) — never lower. */
  heightAt(r: number): number;
}

/** The kind a plan entry or inventory entry names. "endmill" and
 * "drill" both map to a flat profile today (a drill bit's peck
 * cuts a flat-bottomed hole in the dexel model; its point angle is
 * not modelled). V4.15–V4.17 extend the *generator* to the
 * ball-nose / V-bit / bull-nose kinds the sim already has. */
export type InventoryToolKind = "endmill" | "drill" | "ball-nose" | "v-bit" | "spot-drill" | "reamer" | "tap" | "bull-nose" | "t-slot" | "radius-bit" | "thread-mill" | "dovetail" | "core-box" | "ogee" | "cove" | "bead" | "thumbnail" | "astragal" | "ovolo" | "scotia" | "cavetto" | "tonguegroove" | "fingerjoint" | "halflap" | "rabbet" | "bridle";

/** The flute direction of an endmill (V4.21d): which way the
 * flutes push the chips. "up-cut" lifts chips out of the cut
 * (chip evacuation, but a fuzzy top edge); "down-cut" pushes
 * chips down (clean top face, but packed chips in a blind cut);
 * "compression" is up-cut at the tip and down-cut above it, so a
 * through-cut gets a clean face on BOTH sides — the bit for
 * through-cuts in plywood. A compression bit is geometrically a
 * flat endmill (r(z) = R), so it keeps kind "endmill" and maps
 * to the flat profile in profileForPlanTool; the flute is a
 * property of the tool, not a new kind. Feeds/speeds do not model
 * grain — the flute changes which tool cuts, never the estimate. */
export type FluteDirection = "up-cut" | "down-cut" | "compression";

/** The flute directions a tool entry or a config value may name. */
export const FLUTE_DIRECTIONS: readonly FluteDirection[] = ["up-cut", "down-cut", "compression"];

/** True when the value is one of the three flute directions. */
export function isFluteDirection(value: unknown): value is FluteDirection {
  return value === "up-cut" || value === "down-cut" || value === "compression";
}

/** One entry in a plan's tool list (job.json tool_plan.plans[].layers[]
 * tool_id resolves to one of these; ts/tools.ts PlanToolIn). */
export interface PlanToolEntry {
  id: string;
  kind: string;
  dia_mm: number;
  /** Flute direction (V4.21d), endmills only: "compression" is the
   * through-cut bit. Absent = unspecified (a plain endmill). The
   * profile is the kind's profile — a compression endmill is flat. */
  flute?: FluteDirection | null;
  /** Ball-nose / bull-nose: present when the inventory records it. */
  corner_radius_mm?: number | null;
  /** Radius-bit form radius (v428radiusbitroute). */
  radius_mm?: number | null;
  /** Thread-mill tooth pitch (v428threadmilling). */
  pitch_mm?: number | null;
  /** Thread-mill reach: tip to holder face
   * (v428threadmilling). */
  reach_mm?: number | null;
  /** V-bit included angle in degrees, when the inventory records it. */
  angle_deg?: number | null;
  /** T-slot: neck diameter (the slot width), mm. */
  neck_dia_mm?: number | null;
  /** T-slot: head diameter (the wide cutter), mm. */
  head_dia_mm?: number | null;
  /** T-slot: head height (head top − head bottom), mm. */
  head_height_mm?: number | null;
  /** T-slot: head bottom height above the tip, mm. */
  head_bottom_mm?: number | null;
  /** Ogee bit form profile (v428ogeeedge). */
  profile_width_mm?: number | null;
  profile_height_mm?: number | null;
  concave_radius_mm?: number | null;
  convex_radius_mm?: number | null;
  inflection_offset_mm?: number | null;
  inflection_height_mm?: number | null;
  concave_centre_mm?: [number, number] | null;
  convex_centre_mm?: [number, number] | null;
  /** Cove bit arc centre (v428coveedge). */
  centre_mm?: [number, number] | null;
  /** Bead bit form radii + arc centres (v428beadedge). */
  bead_radius_mm?: number | null;
  quirk_radius_mm?: number | null;
  bead_centre_mm?: [number, number] | null;
  quirk_centre_mm?: [number, number] | null;
  /** Thumbnail bit form profile (v428thumbnailedge). */
  crown_a_mm?: number | null;
  crown_b_mm?: number | null;
  crown_centre_mm?: [number, number] | null;
  fillet_radius_mm?: number | null;
  fillet_centre_mm?: [number, number] | null;
  /** Astragal bit form profile (v428astragaledge). */
  top_quirk_radius_mm?: number | null;
  top_quirk_centre_mm?: [number, number] | null;
  bottom_quirk_radius_mm?: number | null;
  bottom_quirk_centre_mm?: [number, number] | null;
  /** Ovolo bit form profile (v428ovoloedge). */
  crown_radius_mm?: number | null;
  top_fillet_radius_mm?: number | null;
  top_fillet_centre_mm?: [number, number] | null;
  bottom_fillet_radius_mm?: number | null;
  bottom_fillet_centre_mm?: [number, number] | null;
  /** Scotia bit form profile (v428scotiaedge). */
  scoop_radius_mm?: number | null;
  scoop_centre_mm?: [number, number] | null;
  /** Cavetto bit form profile (v428cavettoedge). */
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
   * depth / count of the measured edge; joint +
   * centre_offset + cheeks + pitch_mm above carry
   * the rest, profile_width/height the form. */
  pin_thickness_mm?: number | null;
  socket_width_mm?: number | null;
  pin_protrusion_mm?: number | null;
  socket_depth_mm?: number | null;
  pin_count?: number | null;
  /** Halflap bit-set form (v428halflapedge):
   * lower/upper lap thickness + length of the
   * measured edge; joint + profile_width/height
   * carry the form. */
  lower_thickness_mm?: number | null;
  upper_thickness_mm?: number | null;
  lower_length_mm?: number | null;
  upper_length_mm?: number | null;
  /** Rabbet bit-set form (v428rabbetedge):
   * top/bottom remaining thickness + length of the
   * measured edge; joint + profile_width/height
   * carry the form. */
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
}

/** Feed/spindle override recorded on an inventory tool. Absent
 * means "use the planner defaults". */
export interface ToolFeeds {
  feed_mm_s?: number;
  plunge_mm_s?: number;
  spindle_rpm?: number;
  /** Crib stepdown default (v428toolcrib); absent = planner. */
  stepdown_mm?: number;
  /** Crib stepover default, percent of diameter. */
  stepover_pct?: number;
}

/** One entry in the home's tools.json library (mldxf_config.py
 * _validate_tool). The id carries the diameter (EM3.17 is 3.175 mm,
 * EM6.35 is 6.35 mm); native_label is the compact native
 * designation ("1/4in", "0.50 mm") used when picking the physical
 * tool off the shelf. */
export interface ToolEntry {
  id: string;
  kind: InventoryToolKind;
  dia_mm: number;
  native_label: string;
  notes?: string;
  feeds?: ToolFeeds;
  /** Flute direction (V4.21d), endmill-only: a compression bit
   * records as an EM id with kind "endmill" and flute
   * "compression" — no new kind, no new id prefix in the
   * inventory. Absent = unspecified (a plain endmill). */
  flute?: FluteDirection | null;
  /** Ball-nose / bull-nose corner radius, when the inventory records it. */
  corner_radius_mm?: number | null;
  /** Radius-bit form radius, when the inventory records it. */
  radius_mm?: number | null;
  /** V-bit included angle in degrees, when the inventory records it. */
  angle_deg?: number | null;
}

/** The home's tools.json file. An empty tools list is valid. */
export interface ToolsFile {
  /** File-format version (any integer >= 1 — mldxf_config.py
   * require_version); the loader carries the file's version. */
  version: number;
  tools: ToolEntry[];
}

// ---------------------------------------------------------------- constructors
//
// (Re-homed from ts/tools.ts in V4.10, no logic change.)

/** Magnitude bounds for a physical tool (v426toolmagnitudebounds).
 * The seam used to check dia/stepover > 0 only, so hostile-but-
 * valid magnitudes flew or exploded: a dia 1e6 ball-nose finish
 * flew 295 moves at R 500000, stepover 1e6 left pocket/facing/
 * finish interiors silently uncut, and a tiny positive stepover
 * (1e-9) explodes the pass count like stepover 0 did. Legit
 * census: stored tools dia 0.5..12.7 mm, planner stepover is
 * dia*stepover_pct/100 with pct config-capped (0, 100], ball
 * finish stepover <= 0.5*dia, drill stepover 0 (unused). The
 * bounds are generous past any real tool — 10 um micro tool to
 * a 1 m tool (the estimator's 1 m depth cap) — and a consumed
 * stepover may not exceed the diameter (100% is the config
 * cap; more leaves uncut bands) nor go below 10 um (pass-count
 * explosion). Estimator stance: pricing stays raw (its pocket/
 * facing pitch already floors at 0.1 mm, and planner tools are
 * built inside these bounds); generation refuses by name. */
export const TOOL_DIA_MIN_MM = 0.01;
export const TOOL_DIA_MAX_MM = 1000;
export const TOOL_STEPOVER_MIN_MM = 0.01;

function checkDiameter(diameterMm: number): number {
  if (typeof diameterMm !== "number" || !Number.isFinite(diameterMm) || diameterMm <= 0) {
    throw new CamwiseError("tool_invalid", `tool diameter must be a positive finite number (got ${diameterMm})`);
  }
  if (diameterMm < TOOL_DIA_MIN_MM || diameterMm > TOOL_DIA_MAX_MM) {
    throw new Error(
      `tool diameter ${diameterMm} mm is outside the physical tool range [${TOOL_DIA_MIN_MM}, ${TOOL_DIA_MAX_MM}] mm`,
    );
  }
  return diameterMm;
}

/** The magnitude problem with a plan tool, or null when its
 * dimensions are physical. Only finite positive magnitudes are
 * judged here: absent/non-finite/non-positive dia and stepover
 * belong to the existing guards (the profile seam refuses an
 * unusable dia, pocket/facing keep their legacy dia*0.4
 * stepover fallback, finish refuses stepover <= 0) — this
 * check owns only the hostile-but-valid territory those guards
 * let fly. A positive stepover is judged seam-wide wherever it
 * is recorded (planner forms are always <= dia, drill records
 * 0); `stepoverConsumed` false skips it only where the record
 * carries no stepover at all (profileForPlanTool).
 * `stepoverRequired` (vcarve
 * flat-clearing, which has no fallback) also judges a
 * non-positive/non-finite stepover. */
export function toolMagnitudeProblem(
  tool: { id?: unknown; dia_mm?: unknown; stepover_mm?: unknown },
  opts: { stepoverConsumed: boolean; stepoverRequired?: boolean },
): string | null {
  const dia = tool.dia_mm;
  if (typeof dia === "number" && Number.isFinite(dia) && dia > 0
    && (dia < TOOL_DIA_MIN_MM || dia > TOOL_DIA_MAX_MM)) {
    return `tool ${String(tool.id)} dia_mm ${dia} is outside the physical tool range [${TOOL_DIA_MIN_MM}, ${TOOL_DIA_MAX_MM}] mm`;
  }
  if (opts.stepoverConsumed) {
    const step = tool.stepover_mm;
    if (typeof step !== "number" || !Number.isFinite(step) || step <= 0) {
      if (opts.stepoverRequired) {
        return `tool ${String(tool.id)} stepover_mm ${String(step)} is not a positive finite stepover`;
      }
    } else if (step < TOOL_STEPOVER_MIN_MM
      || (typeof dia === "number" && Number.isFinite(dia) && dia > 0 && step > dia)) {
      return `tool ${String(tool.id)} stepover_mm ${step} is outside [${TOOL_STEPOVER_MIN_MM}, dia_mm ${String(dia)}] mm — a stepover wider than the tool leaves uncut bands, a finer one explodes the pass count`;
    }
  }
  return null;
}

/** Flat endmill: the tip is a disc at z = 0, so the envelope is flat. */
export function makeFlatEndmill(diameterMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  return {
    kind: "flat",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(_z: number): number {
      return R;
    },
    heightAt(_r: number): number {
      return 0;
    },
  };
}

/** Thread mill (v428threadmilling): single-form tooth
 * at the tip — in the dexel model its envelope is the
 * flat disc of its major diameter at the tip plane
 * (the helical groove form itself is declared by the
 * thread record, not the profile). Kind stays distinct
 * so the sim matches the recorded tool, never a flat
 * endmill substituted for it. Pitch/reach are record
 * data validated at the plan seam. */
export function makeThreadMill(diameterMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  return {
    kind: "thread-mill",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(_z: number): number {
      return R;
    },
    heightAt(_r: number): number {
      return 0;
    },
  };
}

/** Ball-nose (hemisphere tip): h(r) = R - sqrt(R^2 - r^2). */
export function makeBallNose(diameterMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  return {
    kind: "ball-nose",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return 0;
      if (z >= R) return R;
      return Math.sqrt(R * R - (R - z) * (R - z));
    },
    heightAt(r: number): number {
      if (r <= 0) return 0;
      if (r >= R) return R;
      return R - Math.sqrt(R * R - r * r);
    },
  };
}

/** Core-box / cove bit (v428flutinggroove): the
 * fluting bit — a half-round convex profile of radius
 * dia/2 whose rotating envelope is the hemisphere
 * h(r) = R - sqrt(R^2 - r^2), swept along a channel
 * centreline it cuts exactly the modeled concave
 * half-round channel of radius R. The kind stays
 * distinct from ball-nose even though the envelope
 * math coincides: a ball-nose is never silently
 * substituted for a recorded core-box bit (different
 * flute form/length, different recorded tool). */
export function makeCoreBox(diameterMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  return {
    kind: "core-box",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return 0;
      if (z >= R) return R;
      return Math.sqrt(R * R - (R - z) * (R - z));
    },
    heightAt(r: number): number {
      if (r <= 0) return 0;
      if (r >= R) return R;
      return R - Math.sqrt(R * R - r * r);
    },
  };
}

/** Ogee bit (v428ogeeedge): the form bit whose
 * rotating envelope is the measured S-curve — radius
 * at height z above the tip is bearing radius
 * (dia/2 - profile width) + curve offset(z), rising
 * from the bearing radius at the tip (wall point) to
 * dia/2 at the profile top (face point); above the
 * profile the shank continues at dia/2. heightAt is
 * the exact inverse through the two measured arcs.
 * The kind stays distinct from roundover/cove/
 * core-box: those bits are never silently substituted
 * for a recorded ogee bit. Shape fields come from the
 * validated measured record — never invented. */
export interface OgeeProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  concave_radius_mm: number;
  convex_radius_mm: number;
  inflection_offset_mm: number;
  inflection_height_mm: number;
  concave_centre_mm: [number, number];
  convex_centre_mm: [number, number];
}
export function makeOgee(
  diameterMm: number, shape: OgeeProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `ogee bit dia ${d} mm profile width ${shape.profile_width_mm} mm ` +
      `height ${shape.profile_height_mm} mm leaves no positive ` +
      `bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    OgeeEdgeRecord,
    "width_mm" | "height_mm" | "concave_radius_mm" |
    "convex_radius_mm" | "inflection_offset_mm" |
    "inflection_height_mm" | "concave_centre_mm" |
    "convex_centre_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    concave_radius_mm: shape.concave_radius_mm,
    convex_radius_mm: shape.convex_radius_mm,
    inflection_offset_mm: shape.inflection_offset_mm,
    inflection_height_mm: shape.inflection_height_mm,
    concave_centre_mm: shape.concave_centre_mm,
    convex_centre_mm: shape.convex_centre_mm,
  };
  return {
    kind: "ogee",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return bearing;
      if (z >= shape.profile_height_mm) return R;
      return bearing + ogeeOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return ogeeHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Cove bit (v428coveedge): the form bit whose
 * rotating envelope is the measured concave curve —
 * radius at height z above the tip is bearing radius
 * (dia/2 - profile width) + curve offset(z), rising
 * from the bearing radius at the tip (wall point) to
 * dia/2 at the profile top (face point); above the
 * profile the shank continues at dia/2. heightAt is
 * the exact inverse through the measured arc. The kind
 * stays distinct from roundover/ogee/core-box: those
 * bits are never silently substituted for a recorded
 * cove bit. Shape fields come from the validated
 * measured record — never invented. */
export interface CoveProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  radius_mm: number;
  centre_mm: [number, number];
}
export function makeCove(
  diameterMm: number, shape: CoveProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `cove bit dia ${d} mm profile width ${shape.profile_width_mm} mm ` +
      `height ${shape.profile_height_mm} mm leaves no positive ` +
      `bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    CoveEdgeRecord,
    "width_mm" | "height_mm" | "radius_mm" | "centre_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    radius_mm: shape.radius_mm,
    centre_mm: shape.centre_mm,
  };
  return {
    kind: "cove",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return bearing;
      if (z >= shape.profile_height_mm) return R;
      return bearing + coveOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return coveHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Bead bit (v428beadedge): the form bit whose
 * rotating envelope is the measured bead+quirk
 * profile — radius at height z above the tip (the
 * ledge) is bearing radius (dia/2 - profile width) +
 * profile offset(z): bearing+bead radius at the tip,
 * dipping to the bearing radius at the bead tangent
 * (the groove in the bit leaves the bead standing),
 * back out through the crown and quirk to dia/2 at
 * the profile top (face point); above the profile the
 * shank continues at dia/2. The profile is
 * re-entrant (offset is not monotone in z), so
 * heightAt is the UPPER envelope only (void above the
 * bead/quirk, monotone in radius) for the sampled
 * profile tables; the CPU interval sweep applies both
 * removal bands from beadShape exactly. The kind
 * stays distinct from roundover/cove/ogee/core-box:
 * those bits are never silently substituted for a
 * recorded bead bit. Shape fields come from the
 * validated measured record — never invented. */
export interface BeadProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  bead_radius_mm: number;
  quirk_radius_mm: number;
  bead_centre_mm: [number, number];
  quirk_centre_mm: [number, number];
}
export function makeBead(
  diameterMm: number, shape: BeadProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.bead_radius_mm > 0) ||
      !(shape.quirk_radius_mm >= 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `bead bit dia ${d} mm profile width ${shape.profile_width_mm} mm ` +
      `height ${shape.profile_height_mm} mm bead radius ` +
      `${shape.bead_radius_mm} mm quirk radius ` +
      `${shape.quirk_radius_mm} mm leaves no positive ` +
      `bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    BeadEdgeRecord,
    "width_mm" | "height_mm" | "bead_radius_mm" | "quirk_radius_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    bead_radius_mm: shape.bead_radius_mm,
    quirk_radius_mm: shape.quirk_radius_mm,
  };
  return {
    kind: "bead",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    beadShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + beadOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return shape.bead_radius_mm;
      if (r >= R) return shape.profile_height_mm;
      return beadUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Thumbnail bit (v428thumbnailedge): the form bit
 * whose rotating envelope is the measured ellipse-
 * crown + shoulder + fillet profile — radius at
 * height z above the tip (the wall point) is bearing
 * radius (dia/2 - profile width) + profile offset(z),
 * rising from the bearing radius at the tip through
 * the fillet and shoulder to dia/2 at the profile top
 * (face point); above the profile the shank continues
 * at dia/2. heightAt is the exact inverse through the
 * measured fillet/crown curves (the plain shoulder is
 * a vertical segment at one radius). The kind stays
 * distinct from roundover/bead/cove/ogee/core-box:
 * those bits are never silently substituted for a
 * recorded thumbnail bit. Shape fields come from the
 * validated measured record — never invented. */
export interface ThumbnailProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  crown_a_mm: number;
  crown_b_mm: number;
  crown_centre_mm: [number, number];
  fillet_radius_mm: number;
  fillet_centre_mm: [number, number];
}
export function makeThumbnail(
  diameterMm: number, shape: ThumbnailProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.crown_a_mm > 0) || !(shape.crown_b_mm > 0) ||
      !(shape.fillet_radius_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `thumbnail bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm crown a ` +
      `${shape.crown_a_mm} mm b ${shape.crown_b_mm} mm ` +
      `fillet radius ${shape.fillet_radius_mm} mm leaves ` +
      `no positive bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    ThumbnailEdgeRecord,
    "width_mm" | "height_mm" | "crown_a_mm" | "crown_b_mm" |
    "fillet_radius_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    crown_a_mm: shape.crown_a_mm,
    crown_b_mm: shape.crown_b_mm,
    fillet_radius_mm: shape.fillet_radius_mm,
  };
  return {
    kind: "thumbnail",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return bearing;
      if (z >= shape.profile_height_mm) return R;
      return bearing + thumbnailOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return thumbnailHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Astragal bit (v428astragaledge): the form bit
 * whose rotating envelope is the measured bottom
 * quirk + half-round + top quirk profile — radius at
 * height z above the tip (the ledge plane) is
 * bearing radius (dia/2 - profile width) + profile
 * offset(z): dia/2-class at the ledge point, dipping
 * to the bearing radius at the half-round centre
 * height, rising to the face point; above the
 * profile the shank continues at dia/2. Re-entrant
 * like bead: heightAt is the upper void floor, the
 * sim removes both void bands from astragalShape
 * exactly. The kind stays distinct from bead/
 * thumbnail/roundover/cove/ogee/core-box: those bits
 * are never silently substituted. Shape fields come
 * from the validated measured record — never
 * invented. */
export interface AstragalProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  bead_radius_mm: number;
  bead_centre_mm: [number, number];
  top_quirk_radius_mm: number;
  top_quirk_centre_mm: [number, number];
  bottom_quirk_radius_mm: number;
  bottom_quirk_centre_mm: [number, number];
}
export function makeAstragal(
  diameterMm: number, shape: AstragalProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.bead_radius_mm > 0) ||
      !(shape.top_quirk_radius_mm > 0) ||
      !(shape.bottom_quirk_radius_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `astragal bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm half-round radius ` +
      `${shape.bead_radius_mm} mm top quirk ` +
      `${shape.top_quirk_radius_mm} mm bottom quirk ` +
      `${shape.bottom_quirk_radius_mm} mm leaves no ` +
      `positive bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    AstragalEdgeRecord,
    "width_mm" | "height_mm" | "bead_radius_mm" |
    "top_quirk_radius_mm" | "bottom_quirk_radius_mm" |
    "ledge_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    bead_radius_mm: shape.bead_radius_mm,
    top_quirk_radius_mm: shape.top_quirk_radius_mm,
    bottom_quirk_radius_mm: shape.bottom_quirk_radius_mm,
    ledge_mm: shape.bead_radius_mm + shape.bottom_quirk_radius_mm,
  };
  return {
    kind: "astragal",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    astragalShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + astragalOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) {
        return shape.bottom_quirk_radius_mm + shape.bead_radius_mm;
      }
      if (r >= R) return shape.profile_height_mm;
      return astragalUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Ovolo bit (v428ovoloedge): the form bit
 * whose rotating envelope is the measured bottom
 * fillet + crown + top fillet profile — radius at
 * height z above the tip (the ledge plane) is
 * bearing radius (dia/2 - profile width) + profile
 * offset(z): bearing+ledge at the ledge point,
 * rising monotonically to dia/2 at the face point;
 * above the profile the shank continues at dia/2.
 * Single upper void band (not re-entrant): heightAt
 * is the void floor, the sim removes exactly that
 * band from ovoloShape. The kind stays distinct
 * from bead/astragal/
 * thumbnail/roundover/cove/ogee/core-box: those bits
 * are never silently substituted. Shape fields come
 * from the validated measured record — never
 * invented. */
export interface OvoloProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  crown_radius_mm: number;
  crown_centre_mm: [number, number];
  top_fillet_radius_mm: number;
  top_fillet_centre_mm: [number, number];
  bottom_fillet_radius_mm: number;
  bottom_fillet_centre_mm: [number, number];
}
export function makeOvolo(
  diameterMm: number, shape: OvoloProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.crown_radius_mm > 0) ||
      !(shape.top_fillet_radius_mm > 0) ||
      !(shape.bottom_fillet_radius_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `ovolo bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm crown radius ` +
      `${shape.crown_radius_mm} mm top fillet ` +
      `${shape.top_fillet_radius_mm} mm bottom fillet ` +
      `${shape.bottom_fillet_radius_mm} mm leaves no ` +
      `positive bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    OvoloEdgeRecord,
    "width_mm" | "height_mm" | "crown_radius_mm" |
    "top_fillet_radius_mm" | "bottom_fillet_radius_mm" |
    "ledge_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    crown_radius_mm: shape.crown_radius_mm,
    top_fillet_radius_mm: shape.top_fillet_radius_mm,
    bottom_fillet_radius_mm: shape.bottom_fillet_radius_mm,
    ledge_mm: shape.bottom_fillet_centre_mm[0],
  };
  return {
    kind: "ovolo",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    ovoloShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + ovoloOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return ovoloUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Scotia bit (v428scotiaedge): the form bit
 * whose rotating envelope is the measured bottom
 * fillet + scoop + top fillet profile — radius at
 * height z above the tip (the ledge plane) is
 * bearing radius (dia/2 - profile width) + profile
 * offset(z): bearing+ledge at the ledge point,
 * rising monotonically to dia/2 at the face point;
 * above the profile the shank continues at dia/2.
 * Single upper void band (not re-entrant): heightAt
 * is the void floor, the sim removes exactly that
 * band from scotiaShape. The kind stays distinct
 * from bead/astragal/
 * thumbnail/roundover/cove/ogee/core-box: those bits
 * are never silently substituted. Shape fields come
 * from the validated measured record — never
 * invented. */
export interface ScotiaProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  scoop_radius_mm: number;
  scoop_centre_mm: [number, number];
  top_fillet_radius_mm: number;
  top_fillet_centre_mm: [number, number];
  bottom_fillet_radius_mm: number;
  bottom_fillet_centre_mm: [number, number];
}
export function makeScotia(
  diameterMm: number, shape: ScotiaProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.scoop_radius_mm > 0) ||
      !(shape.top_fillet_radius_mm > 0) ||
      !(shape.bottom_fillet_radius_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `scotia bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm scoop radius ` +
      `${shape.scoop_radius_mm} mm top fillet ` +
      `${shape.top_fillet_radius_mm} mm bottom fillet ` +
      `${shape.bottom_fillet_radius_mm} mm leaves no ` +
      `positive bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    ScotiaEdgeRecord,
    "width_mm" | "height_mm" | "scoop_radius_mm" |
    "top_fillet_radius_mm" | "bottom_fillet_radius_mm" |
    "ledge_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    scoop_radius_mm: shape.scoop_radius_mm,
    top_fillet_radius_mm: shape.top_fillet_radius_mm,
    bottom_fillet_radius_mm: shape.bottom_fillet_radius_mm,
    ledge_mm: shape.bottom_fillet_centre_mm[0],
  };
  return {
    kind: "scotia",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    scotiaShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + scotiaOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return scotiaUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Cavetto bit (v428cavettoedge): the form bit
 * whose rotating envelope is the measured bottom
 * fillet + quarter-round arc + top ledge/band
 * profile — radius at
 * height z above the tip (the ledge plane) is
 * bearing radius (dia/2 - profile width) + profile
 * offset(z): bearing+ledge at the ledge point,
 * rising monotonically to dia/2 at the face point;
 * above the profile the shank continues at dia/2.
 * Single upper void band (not re-entrant): heightAt
 * is the void floor, the sim removes exactly that
 * band from cavettoShape. The kind stays distinct
 * from bead/astragal/
 * thumbnail/roundover/cove/ogee/core-box: those bits
 * are never silently substituted. Shape fields come
 * from the validated measured record — never
 * invented. */
export interface CavettoProfileShape {
  profile_width_mm: number;
  profile_height_mm: number;
  arc_radius_mm: number;
  arc_centre_mm: [number, number];
  bottom_fillet_radius_mm: number;
  bottom_fillet_centre_mm: [number, number];
  ledge_mm: number;
  top_ledge_mm: number;
  top_band_mm: number;
}
export function makeCavetto(
  diameterMm: number, shape: CavettoProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.arc_radius_mm > 0) ||
      !(shape.bottom_fillet_radius_mm > 0) ||
      !(shape.ledge_mm >= 0) ||
      !(shape.top_ledge_mm > 0) ||
      !(shape.top_band_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `cavetto bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm arc radius ` +
      `${shape.arc_radius_mm} mm bottom fillet ` +
      `${shape.bottom_fillet_radius_mm} mm ledge ` +
      `${shape.ledge_mm} mm top ledge ` +
      `${shape.top_ledge_mm} mm top band ` +
      `${shape.top_band_mm} mm leaves no ` +
      `positive bearing radius — record the real bit`,
    );
  }
  const rec: Pick<
    CavettoEdgeRecord,
    "width_mm" | "height_mm" | "arc_radius_mm" |
    "bottom_fillet_radius_mm" | "ledge_mm" |
    "top_ledge_mm" | "top_band_mm"
  > = {
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    arc_radius_mm: shape.arc_radius_mm,
    bottom_fillet_radius_mm: shape.bottom_fillet_radius_mm,
    ledge_mm: shape.ledge_mm,
    top_ledge_mm: shape.top_ledge_mm,
    top_band_mm: shape.top_band_mm,
  };
  return {
    kind: "cavetto",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    cavettoShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + cavettoOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return cavettoUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Tonguegroove bit set (v428tonguegrooveedge):
 * tongue bit = two discs at the cheek bands,
 * groove bit = one disc at the channel band; the
 * rotating envelope radius at height z above the
 * tip plane is bearing radius (dia/2 - width) +
 * profile offset(z): dia/2 inside a void band
 * (disc reaches the shoulder/groove bottom),
 * bearing outside it (shaft tangent at the wall
 * outline preserves tongue/lips); above the profile
 * the shank continues at dia/2. heightAt is the
 * upper void floor; the sim removes exactly the
 * validated void intervals from tonguegrooveShape.
 * The kind stays distinct from scotia/cove/bead/
 * roundover/core-box: those bits are never silently
 * substituted. Shape fields come from the validated
 * measured record — never invented. */
export interface TonguegrooveProfileShape {
  joint: "tongue" | "groove";
  profile_width_mm: number;
  profile_height_mm: number;
  band_thickness_mm: number;
  centre_offset_mm: number;
  face_cheek_mm: number;
  tip_cheek_mm: number;
  tongue_thickness_mm: number;
  groove_width_mm: number;
  tongue_protrusion_mm: number;
  groove_depth_mm: number;
}
export function makeTonguegroove(
  diameterMm: number, shape: TonguegrooveProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.band_thickness_mm > 0) ||
      !(shape.face_cheek_mm > 0) ||
      !(shape.tip_cheek_mm > 0) ||
      !(shape.tongue_thickness_mm > 0) ||
      !(shape.groove_width_mm > 0) ||
      !(shape.tongue_protrusion_mm > 0) ||
      !(shape.groove_depth_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `tonguegroove bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm band thickness ` +
      `${shape.band_thickness_mm} mm leaves no ` +
      `positive bearing radius — record the real bit set`,
    );
  }
  const rec: Pick<
    TonguegrooveEdgeRecord,
    "joint" | "width_mm" | "height_mm" |
    "band_thickness_mm" | "centre_offset_mm" |
    "face_cheek_mm" | "tip_cheek_mm"
  > = {
    joint: shape.joint,
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    band_thickness_mm: shape.band_thickness_mm,
    centre_offset_mm: shape.centre_offset_mm,
    face_cheek_mm: shape.face_cheek_mm,
    tip_cheek_mm: shape.tip_cheek_mm,
  };
  return {
    kind: "tonguegroove",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    tonguegrooveShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + tonguegrooveOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return tonguegrooveUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Fingerjoint bit set (v428fingerjointedge):
 * pin bit = discs at the void bands between/
 * around the pins, socket bit = discs at the
 * channel bands; the
 * rotating envelope radius at height z above the
 * tip plane is bearing radius (dia/2 - width) +
 * profile offset(z): dia/2 inside a void band
 * (disc reaches the shoulder/groove bottom),
 * bearing outside it (shaft tangent at the wall
 * outline preserves pins/lands); above the profile
 * the shank continues at dia/2. heightAt is the
 * upper void floor; the sim removes exactly the
 * validated void intervals from fingerjointShape.
 * The kind stays distinct from tonguegroove/scotia/cove/bead/
 * roundover/core-box: those bits are never silently
 * substituted. Shape fields come from the validated
 * measured record — never invented. */
export interface FingerjointProfileShape {
  joint: "pins" | "sockets";
  profile_width_mm: number;
  profile_height_mm: number;
  band_width_mm: number;
  count: number;
  pitch_mm: number;
  centre_offset_mm: number;
  face_cheek_mm: number;
  tip_cheek_mm: number;
  pin_thickness_mm: number;
  socket_width_mm: number;
  pin_protrusion_mm: number;
  socket_depth_mm: number;
}
export function makeFingerjoint(
  diameterMm: number, shape: FingerjointProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.band_width_mm > 0) ||
      !(shape.count >= 2) || !(shape.pitch_mm > 0) ||
      !(shape.face_cheek_mm > 0) ||
      !(shape.tip_cheek_mm > 0) ||
      !(shape.pin_thickness_mm > 0) ||
      !(shape.socket_width_mm > 0) ||
      !(shape.pin_protrusion_mm > 0) ||
      !(shape.socket_depth_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `fingerjoint bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm band thickness ` +
      `${shape.band_width_mm} mm leaves no ` +
      `positive bearing radius — record the real bit set`,
    );
  }
  const rec: Pick<
    FingerjointEdgeRecord,
    "joint" | "width_mm" | "height_mm" |
    "band_width_mm" | "count" | "pitch_mm" |
    "centre_offset_mm" | "face_cheek_mm" |
    "tip_cheek_mm"
  > = {
    joint: shape.joint,
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    band_width_mm: shape.band_width_mm,
    count: shape.count,
    pitch_mm: shape.pitch_mm,
    centre_offset_mm: shape.centre_offset_mm,
    face_cheek_mm: shape.face_cheek_mm,
    tip_cheek_mm: shape.tip_cheek_mm,
  };
  return {
    kind: "fingerjoint",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    fingerjointShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + fingerjointOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return fingerjointUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Halflap bit set (v428halflapedge): lower bit /
 * upper bit = cutter disc over the lap-depth waste
 * band, bearing over the lap-thickness band; the
 * rotating envelope radius at height z above the
 * tip plane is bearing radius (dia/2 - lap length)
 * + profile offset(z): dia/2 inside the waste band
 * (disc reaches the shoulder), bearing outside it
 * (shaft tangent at the wall outline preserves the
 * lap); above the profile the shank continues at
 * dia/2. heightAt is the lap face height; the sim
 * removes exactly the validated waste interval
 * from halflapShape. The kind stays distinct from
 * tonguegroove/fingerjoint/scotia/cove/bead/
 * roundover/core-box: those bits are never silently
 * substituted. Shape fields come from the validated
 * measured record — never invented. */
export interface HalflapProfileShape {
  joint: "lower" | "upper";
  profile_width_mm: number;
  profile_height_mm: number;
  lap_thickness_mm: number;
  lap_depth_mm: number;
  lower_thickness_mm: number;
  upper_thickness_mm: number;
  lower_length_mm: number;
  upper_length_mm: number;
}
export function makeHalflap(
  diameterMm: number, shape: HalflapProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.lap_thickness_mm > 0) ||
      !(shape.lap_depth_mm > 0) ||
      !(shape.lower_thickness_mm > 0) ||
      !(shape.upper_thickness_mm > 0) ||
      !(shape.lower_length_mm > 0) ||
      !(shape.upper_length_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `halflap bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm lap thickness ` +
      `${shape.lap_thickness_mm} mm leaves no ` +
      `positive bearing radius — record the real bit set`,
    );
  }
  const rec: Pick<
    HalflapEdgeRecord,
    "joint" | "width_mm" | "height_mm" |
    "lap_thickness_mm" | "lap_depth_mm"
  > = {
    joint: shape.joint,
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    lap_thickness_mm: shape.lap_thickness_mm,
    lap_depth_mm: shape.lap_depth_mm,
  };
  return {
    kind: "halflap",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    halflapShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + halflapOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return halflapUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Rabbet bit set (v428rabbetedge): top bit /
 * bottom bit = cutter disc over the depth waste
 * band, bearing over the remaining band; the
 * rotating envelope radius at height z above the
 * tip plane is bearing radius (dia/2 - rabbet width)
 * + profile offset(z): dia/2 inside the waste band
 * (disc reaches the shoulder), bearing outside it
 * (shaft tangent at the wall outline preserves the
 * remaining material); above the profile the shank continues at
 * dia/2. heightAt is the step floor height; the sim
 * removes exactly the validated waste interval
 * from rabbetShape. The kind stays distinct from
 * halflap/tonguegroove/fingerjoint/scotia/cove/bead/
 * roundover/core-box: those bits are never silently
 * substituted. Shape fields come from the validated
 * measured record — never invented. */
export interface RabbetProfileShape {
  joint: "top" | "bottom";
  profile_width_mm: number;
  profile_height_mm: number;
  remaining_thickness_mm: number;
  depth_mm: number;
  top_remaining_mm: number;
  bottom_remaining_mm: number;
  top_width_mm: number;
  bottom_width_mm: number;
}
export function makeRabbet(
  diameterMm: number, shape: RabbetProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const bearing = R - shape.profile_width_mm;
  if (!(bearing > 0) || !(shape.profile_height_mm > 0) ||
      !(shape.remaining_thickness_mm > 0) ||
      !(shape.depth_mm > 0) ||
      !(shape.top_remaining_mm > 0) ||
      !(shape.bottom_remaining_mm > 0) ||
      !(shape.top_width_mm > 0) ||
      !(shape.bottom_width_mm > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `rabbet bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm remaining thickness ` +
      `${shape.remaining_thickness_mm} mm leaves no ` +
      `positive bearing radius — record the real bit set`,
    );
  }
  const rec: Pick<
    RabbetEdgeRecord,
    "joint" | "width_mm" | "height_mm" |
    "remaining_thickness_mm" | "depth_mm"
  > = {
    joint: shape.joint,
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    remaining_thickness_mm: shape.remaining_thickness_mm,
    depth_mm: shape.depth_mm,
  };
  return {
    kind: "rabbet",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    rabbetShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= shape.profile_height_mm) return R;
      return bearing + rabbetOffsetAtHeightMm(rec, z);
    },
    heightAt(r: number): number {
      if (r <= bearing) return 0;
      if (r >= R) return shape.profile_height_mm;
      return rabbetUpperHeightAtOffsetMm(rec, r - bearing);
    },
  };
}

/** Bridle bit set (v428bridleedge): tenon bit =
 * paired cutter discs at the two cheek bands,
 * mortise bit = one disc at the channel band; the
 * rotating envelope radius at height z above the
 * tip plane is dia/2 inside a void band and 0
 * outside it (no shaft material in the tenon band
 * / mortise lips). The axis runs contour loops
 * inset by dia/2 from the segment side walls and
 * shoulder/bottom, exiting the mouth, so the disc
 * union is exactly the modeled segment volume
 * with inner corner radius dia/2. heightAt is the
 * upper void surface; the sim removes exactly the
 * validated void intervals from bridleShape. The
 * kind stays distinct from tonguegroove/
 * fingerjoint/halflap/scotia/cove/bead/roundover/
 * core-box: those bits are never silently
 * substituted. Shape fields come from the
 * validated measured record — never invented. */
export interface BridleProfileShape {
  joint: "tenon" | "mortise";
  profile_width_mm: number;
  profile_height_mm: number;
  band_thickness_mm: number;
  centre_offset_mm: number;
  face_cheek_mm: number;
  tip_cheek_mm: number;
  span_length_mm: number;
  corner_radius_mm: number;
  tenon_thickness_mm: number;
  mortise_width_mm: number;
  tenon_length_mm: number;
  mortise_depth_mm: number;
  tenon_segment_mm: number;
  mortise_segment_mm: number;
}
export function makeBridle(
  diameterMm: number, shape: BridleProfileShape,
): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  if (!(shape.profile_height_mm > 0) ||
      !(shape.band_thickness_mm > 0) ||
      !(shape.face_cheek_mm > 0) ||
      !(shape.tip_cheek_mm > 0) ||
      Math.abs(R - shape.corner_radius_mm) > 0.05 ||
      d >= shape.span_length_mm) {
    throw new CamwiseError(
      "tool_invalid",
      `bridle bit dia ${d} mm profile width ` +
      `${shape.profile_width_mm} mm height ` +
      `${shape.profile_height_mm} mm corner radius ` +
      `${shape.corner_radius_mm} mm segment ` +
      `${shape.span_length_mm} mm does not fit the ` +
      `measured joint (dia/2 must equal the corner ` +
      `radius and dia must fit the segment) — record ` +
      `the real bit set`,
    );
  }
  const rec: Pick<
    BridleEdgeRecord,
    "joint" | "width_mm" | "height_mm" |
    "band_thickness_mm" | "centre_offset_mm" |
    "face_cheek_mm" | "tip_cheek_mm" |
    "span_length_mm" | "corner_radius_mm"
  > = {
    joint: shape.joint,
    width_mm: shape.profile_width_mm,
    height_mm: shape.profile_height_mm,
    band_thickness_mm: shape.band_thickness_mm,
    centre_offset_mm: shape.centre_offset_mm,
    face_cheek_mm: shape.face_cheek_mm,
    tip_cheek_mm: shape.tip_cheek_mm,
    span_length_mm: shape.span_length_mm,
    corner_radius_mm: shape.corner_radius_mm,
  };
  return {
    kind: "bridle",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    bridleShape: shape,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z < 0 || z >= shape.profile_height_mm) return 0;
      return bridleInVoidBandMm(rec, z) ? R : 0;
    },
    heightAt(r: number): number {
      if (r <= 0) return 0;
      return bridleUpperHeightAtOffsetMm(rec, 0);
    },
  };
}

/** V-bit (cone from a sharp tip): r(z) = z * tan(theta/2), so
 * h(r) = r / tan(theta/2). The cone is capped at the stated
 * diameter — beyond it the bit does not exist. */
/** Reamer (v428reamerfinish): cylindrical finish
 * tool — in the dexel model its envelope is the flat
 * disc of its diameter at the tip plane (the chamfer
 * lead is not modelled). Kind stays distinct so the
 * sim matches the recorded reamer, never a flat
 * endmill/drill substituted for it. */
export function makeReamer(diameterMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  return {
    kind: "reamer",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(_z: number): number {
      return R;
    },
    heightAt(_r: number): number {
      return 0;
    },
  };
}

/** Tap (v428rigidtapping): rigid-tapping tool — in
 * the dexel model its envelope is the flat disc of
 * its major diameter at the tip plane (the thread
 * form itself is declared by the rigidtapping record,
 * not the profile). Kind stays distinct so the sim
 * matches the recorded tap, never an endmill/
 * thread-mill/drill substituted for it. */
export function makeTap(diameterMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  return {
    kind: "tap",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(_z: number): number {
      return R;
    },
    heightAt(_r: number): number {
      return 0;
    },
  };
}

export function makeVBit(angleDeg: number, diameterMm: number): ToolProfile {
  if (typeof angleDeg !== "number" || !Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg >= 180) {
    throw new CamwiseError("tool_invalid", `V-bit included angle must be in (0, 180) degrees (got ${angleDeg})`);
  }
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  const tanHalf = Math.tan(((angleDeg / 2) * Math.PI) / 180);
  return {
    kind: "v-bit",
    diameterMm: d,
    angleDeg,
    cornerRadiusMm: null,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return 0;
      return Math.min(R, z * tanHalf);
    },
    heightAt(r: number): number {
      if (r <= 0) return 0;
      return r / tanHalf;
    },
  };
}

/** Bull-nose / corner-radius (torus fillet): flat across the middle
 * (r <= R - rc), then the fillet up to the corner radius. A corner
 * radius of 0 normalises to a flat endmill; rc == R IS a ball-nose. */
export function makeBullNose(diameterMm: number, cornerRadiusMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const R = d / 2;
  if (typeof cornerRadiusMm !== "number" || !Number.isFinite(cornerRadiusMm) || cornerRadiusMm < 0 || cornerRadiusMm > R) {
    throw new CamwiseError("tool_invalid", `bull-nose corner radius must be in [0, ${R}] mm (got ${cornerRadiusMm})`);
  }
  if (cornerRadiusMm === 0) return makeFlatEndmill(d);
  if (cornerRadiusMm === R) return makeBallNose(d);
  const rc = cornerRadiusMm;
  const rFlat = R - rc;
  return {
    kind: "bull-nose",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: rc,
    radiusMm: R,
    radiusAt(z: number): number {
      if (z <= 0) return 0;
      if (z >= rc) return R;
      return rFlat + Math.sqrt(rc * rc - (rc - z) * (rc - z));
    },
    heightAt(r: number): number {
      if (r <= rFlat) return 0;
      if (r >= R) return rc;
      const dr = r - rFlat;
      return rc - Math.sqrt(rc * rc - dr * dr);
    },
  };
}

/** Radius / roundover form bit (v428radiusbitroute): a
 * concave quarter-round flute. dia_mm is the MAJOR
 * diameter (flute top); radius_mm the form radius Rb;
 * the minor (bearing) radius is dia/2 - Rb and must be
 * positive — a bit with dia <= 2*Rb has no minor
 * diameter and refuses by name. The tip plane is the
 * flute bottom (wall tangent): heightAt(r) is 0 inside
 * the minor radius (the bearing disc — waste-side
 * groove floor in the dexel model), then the concave
 * arc sqrt(Rb^2 - (Rmax - r)^2) rising to Rb at the
 * rim Rmax = dia/2. radiusAt(z) inverts it on the
 * flute band; above the flute it reads the major
 * radius (the envelope max — the shank/holder
 * collision is carried by the holder dims). */
export function makeRadiusBit(diameterMm: number, radiusMm: number): ToolProfile {
  const d = checkDiameter(diameterMm);
  const Rmax = d / 2;
  if (
    typeof radiusMm !== "number" || !Number.isFinite(radiusMm) ||
    radiusMm <= 0 || radiusMm >= Rmax
  ) {
    throw new CamwiseError(
      "tool_invalid",
      `radius-bit form radius must be in (0, ${Rmax}) mm for a ${d} mm major diameter ` +
        `(dia must exceed 2*radius so a minor/bearing diameter exists; got radius ${radiusMm} mm)`,
    );
  }
  const Rb = radiusMm;
  const rMin = Rmax - Rb;
  return {
    kind: "radius-bit",
    diameterMm: d,
    angleDeg: null,
    cornerRadiusMm: null,
    formRadiusMm: Rb,
    radiusMm: Rmax,
    radiusAt(z: number): number {
      if (z <= 0) return rMin;
      if (z >= Rb) return Rmax;
      return Rmax - Math.sqrt(Rb * Rb - z * z);
    },
    heightAt(r: number): number {
      if (r <= rMin) return 0;
      if (r >= Rmax) return Rb;
      const dr = Rmax - r;
      return Math.sqrt(Math.max(0, Rb * Rb - dr * dr));
    },
  };
}

/** T-slot cutter (re-entrant — V4_SIM_SPEC.md §3.5): a narrow
 * neck (the slot width) below a wider head. The head cuts a
 * channel wider than the neck slot, leaving a roof above it — so
 * the profile is NOT a function of radius and `heightAt` cannot
 * express it (it throws for a T-slot; use the cross-section).
 *
 * Parameters: neck diameter (the slot the cutter enters through),
 * head diameter (the channel it cuts), head height (head top −
 * head bottom), head bottom height above the tip. The head top is
 * headBottom + headHeight. Above the head the shank continues at
 * the neck diameter. The tool's envelope radius is the HEAD
 * radius (the widest part — the footprint the pre-pass inflates
 * by). */
export function makeTSlot(
  neckDiaMm: number,
  headDiaMm: number,
  headHeightMm: number,
  headBottomMm: number,
): ToolProfile {
  const neckD = checkDiameter(neckDiaMm);
  const headD = checkDiameter(headDiaMm);
  if (!(headD > neckD)) {
    throw new CamwiseError("tool_invalid", `T-slot head diameter (${headD} mm) must exceed the neck diameter (${neckD} mm)`);
  }
  if (!(headHeightMm > 0) || !Number.isFinite(headHeightMm)) {
    throw new CamwiseError("tool_invalid", `T-slot head height must be a positive finite number (got ${headHeightMm})`);
  }
  if (!(headBottomMm >= 0) || !Number.isFinite(headBottomMm)) {
    throw new CamwiseError("tool_invalid", `T-slot head bottom must be a non-negative finite number (got ${headBottomMm})`);
  }
  const neckR = neckD / 2;
  const headR = headD / 2;
  const headBottom = headBottomMm;
  const headTop = headBottomMm + headHeightMm;
  return {
    kind: "t-slot",
    diameterMm: headD,
    angleDeg: null,
    cornerRadiusMm: null,
    neckRadiusMm: neckR,
    headRadiusMm: headR,
    headBottomMm: headBottom,
    headTopMm: headTop,
    radiusMm: headR,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z < headBottom) return neckR;
      if (z <= headTop) return headR;
      return neckR;
    },
    heightAt(_r: number): number {
      throw new Error(
        "T-slot profile is re-entrant: heightAt(r) is not a function of radius — use toolCrossSection",
      );
    },
  };
}

/** Dovetail cutter (re-entrant — v428dovetailgroove):
 * widest at the tip (cutter dia = groove floor width),
 * tapering at the wall angle from vertical to the neck
 * dia at the cutter height; above that the shank
 * continues at the neck dia. The profile is NOT a
 * function of radius (the angled wall overhangs), so
 * `heightAt` throws like the T-slot; the cross-section
 * is the trapezoid. headRadiusMm/headTopMm carry the
 * cutter radius/height and neckRadiusMm the neck, so
 * the re-entrant sim machinery reads one shape. */
export function makeDovetail(
  cutterDiaMm: number,
  angleDeg: number,
  cutterHeightMm: number,
): ToolProfile {
  const cutterD = checkDiameter(cutterDiaMm);
  if (!(angleDeg > 0) || !(angleDeg < 45) || !Number.isFinite(angleDeg)) {
    throw new CamwiseError("tool_invalid", `dovetail angle must be in (0, 45) degrees from vertical (got ${angleDeg})`);
  }
  if (!(cutterHeightMm > 0) || !Number.isFinite(cutterHeightMm)) {
    throw new CamwiseError("tool_invalid", `dovetail cutter height must be a positive finite number (got ${cutterHeightMm})`);
  }
  const tan = Math.tan((angleDeg * Math.PI) / 180);
  const headR = cutterD / 2;
  const neckR = headR - cutterHeightMm * tan;
  if (!(neckR > 0)) {
    throw new CamwiseError(
      "tool_invalid",
      `dovetail cutter D${cutterD} angle ${angleDeg} deg height ${cutterHeightMm} mm tapers to no neck`,
    );
  }
  return {
    kind: "dovetail",
    diameterMm: cutterD,
    angleDeg,
    cornerRadiusMm: null,
    neckRadiusMm: neckR,
    headRadiusMm: headR,
    headBottomMm: 0,
    headTopMm: cutterHeightMm,
    radiusMm: headR,
    radiusAt(z: number): number {
      if (z < 0) return 0;
      if (z >= cutterHeightMm) return neckR;
      return headR - z * tan;
    },
    heightAt(_r: number): number {
      throw new Error(
        "Dovetail profile is re-entrant: heightAt(r) is not a function of radius — use toolCrossSection",
      );
    },
  };
}

/** True when the profile is re-entrant (its cross-section is not a
 * height function of radius). Only the T-slot kind today. */
export function isReentrant(profile: ToolProfile): boolean {
  return profile.kind === "t-slot" || profile.kind === "dovetail";
}

/** The tier a chunk must be at before this tool's moves sweep it
 * (§5.1 seeding, §5.2 bail): a re-entrant tool needs Tier 2 (two
 * intervals — the channel + the roof); every other tool needs
 * Tier 0 on its own (a bottom-side cut needs Tier 1 via the
 * move's side, not the tool). */
export function tierRequirement(profile: ToolProfile): number {
  return isReentrant(profile) ? 2 : 0;
}

// ---------------------------------------------------------------- cross-section
//
// V4_SIM_SPEC.md §3.5: the tool profile becomes a 2D
// cross-section — a closed polygon in (r, z), radius from the tool
// axis against height above the tip. A T-slot cutter is re-entrant
// (wider below a narrower neck), so heightAt(r) cannot express it;
// the cross-section is its representation. The four analytic kinds
// are re-expressed as cross-sections derived from their analytic
// heightAt (the same numbers, a second representation — the CPU
// oracle keeps computing heightAt analytically, and the
// cross-section is validated against it).

/** One vertex of a tool cross-section polygon: radius from the
 * tool axis (mm) against height above the tip (mm). */
export type CrossSectionPoint = { r: number; z: number };

/** The tool's cross-section polygon, in (r, z), wound so the
 * polygon's interior is the tool solid below its top. For the
 * analytic kinds the lower boundary is the sampled heightAt
 * envelope (33 points) closed at the envelope's max height; for
 * the T-slot it is the neck + head outline. The polygon is the
 * tool SOLID (the neck is the shank outline); the sweep's cutting
 * band is the head only (§4.6 — the neck is smooth and passes
 * through the pre-cut slot, so it removes nothing). The sweep
 * uses the cross-section only for re-entrant tools (the others
 * keep their analytic heightAt / profile table); this
 * representation exists so the interval kernel and F10 share one
 * tool shape. */
export function toolCrossSection(profile: ToolProfile): CrossSectionPoint[] {
  if (profile.kind === "bead" && profile.beadShape) {
    // Re-entrant outline sampled from radiusAt: the
    // groove that leaves the bead standing is part of
    // the cross-section, not the heightAt envelope.
    const shape = profile.beadShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "astragal" && profile.astragalShape) {
    // Re-entrant outline sampled from radiusAt: the
    // grooves that leave the half-round standing are
    // part of the cross-section, not the heightAt
    // envelope.
    const shape = profile.astragalShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "ovolo" && profile.ovoloShape) {
    // Re-entrant outline sampled from radiusAt: the
    // grooves that leave the crown standing are
    // part of the cross-section, not the heightAt
    // envelope.
    const shape = profile.ovoloShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "scotia" && profile.scotiaShape) {
    // Re-entrant outline sampled from radiusAt: the
    // grooves that leave the scoop standing are
    // part of the cross-section, not the heightAt
    // envelope.
    const shape = profile.scotiaShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "cavetto" && profile.cavettoShape) {
    // Re-entrant outline sampled from radiusAt: the
    // grooves that leave the arc standing are
    // part of the cross-section, not the heightAt
    // envelope.
    const shape = profile.cavettoShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "tonguegroove" && profile.tonguegrooveShape) {
    // Re-entrant outline sampled from radiusAt: the
    // grooves that leave the arc standing are
    // part of the cross-section, not the heightAt
    // envelope.
    const shape = profile.tonguegrooveShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "fingerjoint" && profile.fingerjointShape) {
    // Re-entrant outline sampled from radiusAt: the
    // grooves that leave the arc standing are
    // part of the cross-section, not the heightAt
    // envelope.
    const shape = profile.fingerjointShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "halflap" && profile.halflapShape) {
    const shape = profile.halflapShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "rabbet" && profile.rabbetShape) {
    const shape = profile.rabbetShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "bridle" && profile.bridleShape) {
    const shape = profile.bridleShape;
    const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
    const steps = 64;
    for (let k = 0; k <= steps; k++) {
      const z = (shape.profile_height_mm * k) / steps;
      pts.push({ r: profile.radiusAt(z), z });
    }
    pts.push(
      { r: profile.radiusMm, z: shape.profile_height_mm },
      { r: 0, z: shape.profile_height_mm },
    );
    return pts;
  }
  if (profile.kind === "dovetail") {
    const neckR = profile.neckRadiusMm!;
    const headR = profile.headRadiusMm!;
    const ht = profile.headTopMm!;
    return [
      { r: 0, z: 0 },
      { r: headR, z: 0 },
      { r: neckR, z: ht },
      { r: 0, z: ht },
    ];
  }
  if (profile.kind === "t-slot") {
    const neckR = profile.neckRadiusMm!;
    const headR = profile.headRadiusMm!;
    const hb = profile.headBottomMm!;
    const ht = profile.headTopMm!;
    return [
      { r: 0, z: 0 },
      { r: neckR, z: 0 },
      { r: neckR, z: hb },
      { r: headR, z: hb },
      { r: headR, z: ht },
      { r: 0, z: ht },
    ];
  }
  const R = profile.radiusMm;
  const steps = 32;
  const pts: CrossSectionPoint[] = [{ r: 0, z: 0 }];
  let hMax = 0;
  for (let k = 0; k <= steps; k++) {
    const r = (R * k) / steps;
    const h = profile.heightAt(r);
    if (h > hMax) hMax = h;
    pts.push({ r, z: h });
  }
  pts.push({ r: R, z: hMax }, { r: 0, z: hMax });
  return pts;
}

// ---------------------------------------------------------------- plan tools
//
// A V3.1 plan tool entry: {id, kind, dia_mm, ...}. The V3 toolpaths
// are flat-endmill 2.5D only (V4 adds ball-nose / V-bit generation),
// so every plan tool today maps to a flat profile: kind "endmill"
// and kind "drill" alike — a drill bit's peck cuts a flat-bottomed
// hole in the dexel model (its point angle is not modelled; the
// generator's drill pecks to an exact depth, and the sim shows
// that depth). The mapping is the one place that knows this, so
// when the inventory gains shape data (scope §11.5 — ball-nose
// diameters, V-bit included angles), this is where the new kinds
// plug in: a plan entry naming kind "ball-nose" / "v-bit" /
// "bull-nose" with its parameters becomes that profile, and no
// engine code changes.

/** The plan-tool shape, as the engines receive it — the same
 * shape as PlanToolEntry above (the engines' older name for it). */
export type PlanToolIn = PlanToolEntry;

/** One plan tool entry -> its profile. Throws on an unknown kind
 * or a missing/invalid diameter — the sim never guesses a tool. */
export function profileForPlanTool(tool: PlanToolIn): ToolProfile {
  if (!tool || typeof tool.id !== "string") {
    throw new CamwiseError("tool_invalid", "plan tool has no id");
  }
  const dia = tool.dia_mm;
  if (typeof dia !== "number" || !Number.isFinite(dia) || dia <= 0) {
    throw new CamwiseError("tool_invalid", `plan tool ${tool.id} has no usable dia_mm (got ${dia})`);
  }
  // Magnitude bound (v426toolmagnitudebounds): the constructors
  // enforce it via checkDiameter, but a T-slot's dia_mm is not a
  // constructor argument (neck/head are), so judge it here too.
  const magnitude = toolMagnitudeProblem(tool, { stepoverConsumed: false });
  if (magnitude) throw new CamwiseError("tool_invalid", magnitude);
  switch (tool.kind) {
    case "endmill":
    case "drill":
      return makeFlatEndmill(dia);
    case "ball-nose":
      return makeBallNose(dia);
    case "core-box":
      return makeCoreBox(dia);
    case "ogee": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.concave_radius_mm !== "number" ||
          typeof tool.convex_radius_mm !== "number" ||
          typeof tool.inflection_offset_mm !== "number" ||
          typeof tool.inflection_height_mm !== "number" ||
          !Array.isArray(tool.concave_centre_mm) ||
          !Array.isArray(tool.convex_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is an ogee bit with missing form ` +
          `profile — needs profile_width_mm, profile_height_mm, ` +
          `concave/convex radius, inflection and arc centres ` +
          `from the measured record`,
        );
      }
      return makeOgee(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        concave_radius_mm: tool.concave_radius_mm,
        convex_radius_mm: tool.convex_radius_mm,
        inflection_offset_mm: tool.inflection_offset_mm,
        inflection_height_mm: tool.inflection_height_mm,
        concave_centre_mm: tool.concave_centre_mm,
        convex_centre_mm: tool.convex_centre_mm,
      });
    }
    case "cove": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.radius_mm !== "number" ||
          !Array.isArray(tool.centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a cove bit with missing form ` +
          `profile — needs profile_width_mm, profile_height_mm, ` +
          `radius_mm and arc centre from the measured record`,
        );
      }
      return makeCove(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        radius_mm: tool.radius_mm,
        centre_mm: tool.centre_mm,
      });
    }
    case "bead": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.bead_radius_mm !== "number" ||
          typeof tool.quirk_radius_mm !== "number" ||
          !Array.isArray(tool.bead_centre_mm) ||
          !Array.isArray(tool.quirk_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a bead bit with missing form ` +
          `profile — needs profile_width_mm, profile_height_mm, ` +
          `bead/quirk radius and arc centres from the measured ` +
          `record`,
        );
      }
      return makeBead(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        bead_radius_mm: tool.bead_radius_mm,
        quirk_radius_mm: tool.quirk_radius_mm,
        bead_centre_mm: tool.bead_centre_mm,
        quirk_centre_mm: tool.quirk_centre_mm,
      });
    }
    case "thumbnail": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.crown_a_mm !== "number" ||
          typeof tool.crown_b_mm !== "number" ||
          typeof tool.fillet_radius_mm !== "number" ||
          !Array.isArray(tool.crown_centre_mm) ||
          !Array.isArray(tool.fillet_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a thumbnail bit with missing ` +
          `form profile — needs profile_width_mm, ` +
          `profile_height_mm, crown semi-axes, fillet radius ` +
          `and centres from the measured record`,
        );
      }
      return makeThumbnail(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        crown_a_mm: tool.crown_a_mm,
        crown_b_mm: tool.crown_b_mm,
        crown_centre_mm: tool.crown_centre_mm,
        fillet_radius_mm: tool.fillet_radius_mm,
        fillet_centre_mm: tool.fillet_centre_mm,
      });
    }
    case "astragal": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.bead_radius_mm !== "number" ||
          typeof tool.top_quirk_radius_mm !== "number" ||
          typeof tool.bottom_quirk_radius_mm !== "number" ||
          !Array.isArray(tool.bead_centre_mm) ||
          !Array.isArray(tool.top_quirk_centre_mm) ||
          !Array.isArray(tool.bottom_quirk_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is an astragal bit with missing ` +
          `form profile — needs profile_width_mm, ` +
          `profile_height_mm, half-round radius, both quirk ` +
          `radii and centres from the measured record`,
        );
      }
      return makeAstragal(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        bead_radius_mm: tool.bead_radius_mm,
        bead_centre_mm: tool.bead_centre_mm,
        top_quirk_radius_mm: tool.top_quirk_radius_mm,
        top_quirk_centre_mm: tool.top_quirk_centre_mm,
        bottom_quirk_radius_mm: tool.bottom_quirk_radius_mm,
        bottom_quirk_centre_mm: tool.bottom_quirk_centre_mm,
      });
    }
    case "ovolo": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.crown_radius_mm !== "number" ||
          typeof tool.top_fillet_radius_mm !== "number" ||
          typeof tool.bottom_fillet_radius_mm !== "number" ||
          !Array.isArray(tool.crown_centre_mm) ||
          !Array.isArray(tool.top_fillet_centre_mm) ||
          !Array.isArray(tool.bottom_fillet_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is an ovolo bit with missing ` +
          `form profile — needs profile_width_mm, ` +
          `profile_height_mm, crown radius, both fillet ` +
          `radii and centres from the measured record`,
        );
      }
      return makeOvolo(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        crown_radius_mm: tool.crown_radius_mm,
        crown_centre_mm: tool.crown_centre_mm,
        top_fillet_radius_mm: tool.top_fillet_radius_mm,
        top_fillet_centre_mm: tool.top_fillet_centre_mm,
        bottom_fillet_radius_mm: tool.bottom_fillet_radius_mm,
        bottom_fillet_centre_mm: tool.bottom_fillet_centre_mm,
      });
    }
    case "scotia": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.scoop_radius_mm !== "number" ||
          typeof tool.top_fillet_radius_mm !== "number" ||
          typeof tool.bottom_fillet_radius_mm !== "number" ||
          !Array.isArray(tool.scoop_centre_mm) ||
          !Array.isArray(tool.top_fillet_centre_mm) ||
          !Array.isArray(tool.bottom_fillet_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a scotia bit with missing ` +
          `form profile — needs profile_width_mm, ` +
          `profile_height_mm, scoop radius, both fillet ` +
          `radii and centres from the measured record`,
        );
      }
      return makeScotia(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        scoop_radius_mm: tool.scoop_radius_mm,
        scoop_centre_mm: tool.scoop_centre_mm,
        top_fillet_radius_mm: tool.top_fillet_radius_mm,
        top_fillet_centre_mm: tool.top_fillet_centre_mm,
        bottom_fillet_radius_mm: tool.bottom_fillet_radius_mm,
        bottom_fillet_centre_mm: tool.bottom_fillet_centre_mm,
      });
    }
    case "cavetto": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          typeof tool.arc_radius_mm !== "number" ||
          typeof tool.bottom_fillet_radius_mm !== "number" ||
          typeof tool.ledge_mm !== "number" ||
          typeof tool.top_ledge_mm !== "number" ||
          typeof tool.top_band_mm !== "number" ||
          !Array.isArray(tool.arc_centre_mm) ||
          !Array.isArray(tool.bottom_fillet_centre_mm)) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a cavetto bit with missing ` +
          `form profile — needs profile_width_mm, ` +
          `profile_height_mm, arc/bottom-fillet radii ` +
          `and centres, ledge/top-ledge/top-band from ` +
          `the measured record`,
        );
      }
      return makeCavetto(dia, {
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        arc_radius_mm: tool.arc_radius_mm,
        arc_centre_mm: tool.arc_centre_mm,
        bottom_fillet_radius_mm: tool.bottom_fillet_radius_mm,
        bottom_fillet_centre_mm: tool.bottom_fillet_centre_mm,
        ledge_mm: tool.ledge_mm,
        top_ledge_mm: tool.top_ledge_mm,
        top_band_mm: tool.top_band_mm,
      });
    }
    case "tonguegroove": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          (tool.joint !== "tongue" && tool.joint !== "groove") ||
          typeof tool.tongue_thickness_mm !== "number" ||
          typeof tool.groove_width_mm !== "number" ||
          typeof tool.tongue_protrusion_mm !== "number" ||
          typeof tool.groove_depth_mm !== "number" ||
          typeof tool.centre_offset_mm !== "number" ||
          typeof tool.face_cheek_mm !== "number" ||
          typeof tool.tip_cheek_mm !== "number") {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a tonguegroove bit with missing ` +
          `joint form — needs joint, profile_width_mm, ` +
          `profile_height_mm, tongue thickness, groove width, ` +
          `protrusion, depth, centre offset and cheeks from ` +
          `the measured record`,
        );
      }
      return makeTonguegroove(dia, {
        joint: tool.joint,
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        band_thickness_mm: tool.joint === "tongue"
          ? tool.tongue_thickness_mm : tool.groove_width_mm,
        centre_offset_mm: tool.centre_offset_mm,
        face_cheek_mm: tool.face_cheek_mm,
        tip_cheek_mm: tool.tip_cheek_mm,
        tongue_thickness_mm: tool.tongue_thickness_mm,
        groove_width_mm: tool.groove_width_mm,
        tongue_protrusion_mm: tool.tongue_protrusion_mm,
        groove_depth_mm: tool.groove_depth_mm,
      });
    }
    case "fingerjoint": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          (tool.joint !== "pins" && tool.joint !== "sockets") ||
          typeof tool.pin_thickness_mm !== "number" ||
          typeof tool.socket_width_mm !== "number" ||
          typeof tool.pin_protrusion_mm !== "number" ||
          typeof tool.socket_depth_mm !== "number" ||
          typeof tool.pin_count !== "number" ||
          typeof tool.pitch_mm !== "number" ||
          typeof tool.centre_offset_mm !== "number" ||
          typeof tool.face_cheek_mm !== "number" ||
          typeof tool.tip_cheek_mm !== "number") {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a fingerjoint bit with missing ` +
          `joint form — needs joint, profile_width_mm, ` +
          `profile_height_mm, pin thickness, socket width, ` +
          `protrusion, depth, count, pitch, centre offset ` +
          `and cheeks from ` +
          `the measured record`,
        );
      }
      return makeFingerjoint(dia, {
        joint: tool.joint,
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        band_width_mm: tool.joint === "pins"
          ? tool.pin_thickness_mm : tool.socket_width_mm,
        count: tool.pin_count,
        pitch_mm: tool.pitch_mm,
        centre_offset_mm: tool.centre_offset_mm,
        face_cheek_mm: tool.face_cheek_mm,
        tip_cheek_mm: tool.tip_cheek_mm,
        pin_thickness_mm: tool.pin_thickness_mm,
        socket_width_mm: tool.socket_width_mm,
        pin_protrusion_mm: tool.pin_protrusion_mm,
        socket_depth_mm: tool.socket_depth_mm,
      });
    }
    case "halflap": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          (tool.joint !== "lower" && tool.joint !== "upper") ||
          typeof tool.lower_thickness_mm !== "number" ||
          typeof tool.upper_thickness_mm !== "number" ||
          typeof tool.lower_length_mm !== "number" ||
          typeof tool.upper_length_mm !== "number") {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a halflap bit with missing ` +
          `joint form — needs joint, profile_width_mm, ` +
          `profile_height_mm, lower/upper thickness and ` +
          `lower/upper length from the measured record`,
        );
      }
      const thickness = tool.joint === "lower"
        ? tool.lower_thickness_mm : tool.upper_thickness_mm;
      return makeHalflap(dia, {
        joint: tool.joint,
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        lap_thickness_mm: thickness,
        lap_depth_mm: tool.profile_height_mm - thickness,
        lower_thickness_mm: tool.lower_thickness_mm,
        upper_thickness_mm: tool.upper_thickness_mm,
        lower_length_mm: tool.lower_length_mm,
        upper_length_mm: tool.upper_length_mm,
      });
    }
    case "rabbet": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          (tool.joint !== "top" && tool.joint !== "bottom") ||
          typeof tool.top_remaining_mm !== "number" ||
          typeof tool.bottom_remaining_mm !== "number" ||
          typeof tool.top_width_mm !== "number" ||
          typeof tool.bottom_width_mm !== "number") {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a rabbet bit with missing ` +
          `joint form — needs joint, profile_width_mm, ` +
          `profile_height_mm, top/bottom thickness and ` +
          `top/bottom length from the measured record`,
        );
      }
      const thickness = tool.joint === "top"
        ? tool.top_remaining_mm : tool.bottom_remaining_mm;
      return makeRabbet(dia, {
        joint: tool.joint,
        profile_width_mm: tool.profile_width_mm,
        profile_height_mm: tool.profile_height_mm,
        remaining_thickness_mm: thickness,
        depth_mm: tool.profile_height_mm - thickness,
        top_remaining_mm: tool.top_remaining_mm,
        bottom_remaining_mm: tool.bottom_remaining_mm,
        top_width_mm: tool.top_width_mm,
        bottom_width_mm: tool.bottom_width_mm,
      });
    }
    case "bridle": {
      if (typeof tool.profile_width_mm !== "number" ||
          typeof tool.profile_height_mm !== "number" ||
          (tool.joint !== "tenon" && tool.joint !== "mortise") ||
          typeof tool.tenon_thickness_mm !== "number" ||
          typeof tool.mortise_width_mm !== "number" ||
          typeof tool.tenon_length_mm !== "number" ||
          typeof tool.mortise_depth_mm !== "number" ||
          typeof tool.tenon_segment_mm !== "number" ||
          typeof tool.mortise_segment_mm !== "number" ||
          typeof tool.corner_radius_mm !== "number" ||
          typeof tool.centre_offset_mm !== "number" ||
          typeof tool.face_cheek_mm !== "number" ||
          typeof tool.tip_cheek_mm !== "number") {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a bridle bit with missing ` +
          `joint form — needs joint, profile_width_mm, ` +
          `profile_height_mm, tenon/mortise thickness, ` +
          `length/depth, segment widths, corner radius, ` +
          `centre offset and cheeks from the measured record`,
        );
      }
      return makeBridle(dia, {
        joint: tool.joint,
        profile_width_mm: tool.joint === "tenon"
          ? tool.tenon_length_mm : tool.mortise_depth_mm,
        profile_height_mm: tool.profile_height_mm,
        band_thickness_mm: tool.joint === "tenon"
          ? tool.tenon_thickness_mm : tool.mortise_width_mm,
        centre_offset_mm: tool.centre_offset_mm,
        face_cheek_mm: tool.face_cheek_mm,
        tip_cheek_mm: tool.tip_cheek_mm,
        span_length_mm: tool.joint === "tenon"
          ? tool.tenon_segment_mm : tool.mortise_segment_mm,
        corner_radius_mm: tool.corner_radius_mm,
        tenon_thickness_mm: tool.tenon_thickness_mm,
        mortise_width_mm: tool.mortise_width_mm,
        tenon_length_mm: tool.tenon_length_mm,
        mortise_depth_mm: tool.mortise_depth_mm,
        tenon_segment_mm: tool.tenon_segment_mm,
        mortise_segment_mm: tool.mortise_segment_mm,
      });
    }
    case "v-bit": {
      if (typeof tool.angle_deg !== "number") {
        throw new CamwiseError("tool_invalid", `plan tool ${tool.id} is a V-bit with no angle_deg recorded`);
      }
      return makeVBit(tool.angle_deg, dia);
    }
    case "spot-drill": {
      // Spot/center drill (v428spotdrill): the cutting
      // envelope is the recorded included-angle cone —
      // same cone geometry as a V-bit, distinct kind so
      // a V-bit is never silently substituted.
      if (typeof tool.angle_deg !== "number") {
        throw new CamwiseError("tool_invalid", `plan tool ${tool.id} is a spot drill with no angle_deg recorded`);
      }
      return makeVBit(tool.angle_deg, dia);
    }
    case "reamer": {
      // Reamer (v428reamerfinish): cylindrical finish
      // envelope, distinct kind so an endmill/drill is
      // never silently substituted.
      return makeReamer(dia);
    }
    case "tap": {
      // Tap (v428rigidtapping): major-disc envelope,
      // distinct kind so an endmill/thread-mill/drill
      // is never silently substituted.
      return makeTap(dia);
    }
    case "bull-nose": {
      if (typeof tool.corner_radius_mm !== "number") {
        throw new CamwiseError("tool_invalid", `plan tool ${tool.id} is a bull-nose with no corner_radius_mm recorded`);
      }
      return makeBullNose(dia, tool.corner_radius_mm);
    }
    case "thread-mill": {
      if (typeof tool.pitch_mm !== "number" || !Number.isFinite(tool.pitch_mm) || tool.pitch_mm <= 0 ||
          typeof tool.reach_mm !== "number" || !Number.isFinite(tool.reach_mm) || tool.reach_mm <= 0) {
        throw new CamwiseError("tool_invalid", `plan tool ${tool.id} is a thread-mill with no pitch_mm/reach_mm recorded`);
      }
      return makeThreadMill(dia);
    }
    case "radius-bit": {
      if (typeof tool.radius_mm !== "number") {
        throw new CamwiseError("tool_invalid", `plan tool ${tool.id} is a radius-bit with no radius_mm recorded`);
      }
      return makeRadiusBit(dia, tool.radius_mm);
    }
    case "t-slot": {
      if (typeof tool.neck_dia_mm !== "number" || typeof tool.head_dia_mm !== "number"
        || typeof tool.head_height_mm !== "number" || typeof tool.head_bottom_mm !== "number") {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a T-slot with missing dimensions — needs neck_dia_mm, head_dia_mm, head_height_mm, head_bottom_mm`,
        );
      }
      return makeTSlot(tool.neck_dia_mm, tool.head_dia_mm, tool.head_height_mm, tool.head_bottom_mm);
    }
    case "dovetail": {
      if (typeof tool.angle_deg !== "number" || typeof tool.head_height_mm !== "number"
        || typeof tool.head_bottom_mm !== "number" || tool.head_bottom_mm !== 0) {
        throw new CamwiseError(
          "tool_invalid",
          `plan tool ${tool.id} is a dovetail with missing dimensions — needs angle_deg, head_height_mm, head_bottom_mm 0 (cutter at the tip)`,
        );
      }
      return makeDovetail(dia, tool.angle_deg, tool.head_height_mm);
    }
    default:
      throw new CamwiseError("tool_invalid", `plan tool ${tool.id} has unknown kind ${JSON.stringify(tool.kind)} — no profile for it`);
  }
}

/** Resolve every tool id the job's toolpaths use to a profile, from
 * the chosen plan's tool list. Throws on a tool the plan does not
 * name — a toolpath naming a tool outside its plan is a generator
 * bug, and the sim refuses rather than simulating with a guessed
 * diameter. */
export function toolTableFromPlan(
  planTools: PlanToolIn[],
  toolIds: string[],
): Map<string, ToolProfile> {
  const byId = new Map<string, PlanToolIn>();
  for (const t of planTools ?? []) {
    if (t && typeof t.id === "string") byId.set(t.id, t);
  }
  const out = new Map<string, ToolProfile>();
  for (const id of toolIds) {
    const entry = byId.get(id);
    if (!entry) {
      throw new Error(`tool ${id} is used by the toolpaths but is not in the chosen plan`);
    }
    out.set(id, profileForPlanTool(entry));
  }
  return out;
}
