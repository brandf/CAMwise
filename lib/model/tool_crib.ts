// The tool crib — persistent per-tool defaults the planner
// reads (v428toolcrib, TLa).
//
// Before this slice tool data was config-scattered: candidate
// sizes in config (standard_endmills_in/mm), the feed formula
// in code (toolplan makeEndmill), and the home tools.json
// inventory advisory-only (owned flags; "the pipeline does not
// read the libraries") — a recorded per-tool feeds block
// changed nothing, and an invalid tools.json was snapshot-
// recorded while the plan proceeded on formula tools.
//
// The crib is that same home tools.json, promoted: each entry
// may carry feeds (feed/plunge/spindle/stepdown/stepover_pct)
// the planner uses as that tool's defaults. The shipped
// tool-crib.default.json (= DEFAULT_TOOL_CRIB below) is the
// standard candidate sizes with feeds ABSENT — absent means
// the planner-default formula, labelled as such, never an
// invented proven feed/speed. Held/proven data stays absent
// until Brandon records it in his home crib.
//
// Precedence (config overrides win):
//   toolplan.tool_overrides[<id>]   (per-tool config override)
//   > config global feed/plunge (non-null) and explicit
//     config spindle_rpm/stepdown_mm/stepover_pct
//   > crib entry feeds
//   > planner defaults (formula / TOOLPLAN_DEFAULTS)
// Candidate sizes stay the standard list: the inventory is
// advisory, never constraining (standing rule) — a tool absent
// from the crib still plans, flagged not-owned as before. The
// crib supplies defaults for tools it lists; it does not gate
// which tools may be planned.
//
// Provenance: a plan tool records defaults_source only for
// fields a non-planner-default source supplied (crib / config
// / config-override), so a default-crib plan is byte-identical
// to the pre-crib plan and the setup packet can surface where
// every non-default number came from.
//
// Refusals are named, before outputs: a malformed crib
// (duplicate id, unknown kind, dia/id mismatch, bad feeds,
// malformed JSON) is tool_crib_invalid; a config override
// naming a tool in neither the crib nor the default crib is
// tool_crib_unknown_tool — no silent invented tool. A missing
// or empty tools.json is not an error: it is "no crib
// recorded", and the default crib applies.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CamwiseError } from "./errors.ts";
import { isFluteDirection, type FluteDirection, type InventoryToolKind } from "./tools.ts";

/** Per-tool feed/spindle defaults recorded on a crib entry.
 * Every field optional: absent = planner default for that
 * field. stepover_pct is percent of diameter. */
export interface ToolCribFeeds {
  feed_mm_s?: number;
  plunge_mm_s?: number;
  spindle_rpm?: number;
  stepdown_mm?: number;
  stepover_pct?: number;
}

/** Holder/shank dimensions (v428holdercollision, COb): the
 * larger-diameter body above the flute. dia_mm is the holder
 * (collet nut / chuck) diameter; length_mm is the EXPOSED
 * length from the tool tip to the holder face (stickout) —
 * the dimension that positions the holder cylinder for the
 * sim-verify collision check (bottom face at tip_z +
 * length_mm, extending up). The holder body's own length
 * upward never reaches a clamp box (bed to stock top) or
 * the stock top, so it is not modelled. Either field may be
 * recorded alone; the other falls through the precedence. */
export interface HolderDims {
  dia_mm?: number;
  length_mm?: number;
}

/** Where a holder field's value came from.
 * "default-unproven" is the labelled sane default below —
 * never a measured holder. */
export type HolderSource = "crib" | "config" | "config-override" | "default-unproven";

/** A plan tool's resolved holder: both dims present, each
 * with its source. Stamped on every plan tool so sim verify
 * checks the holder the plan actually assumed. */
export interface ToolHolder {
  dia_mm: number;
  length_mm: number;
  sources: { dia_mm: HolderSource; length_mm: HolderSource };
}

/** Labelled default holder (v428holdercollision): a 3/4in
 * collet-nut-class body on 1in of stickout — sane for a
 * trim-router spindle, explicitly NOT measured on Brandon's
 * tools. Record the real holder in the crib or config; the
 * source label travels with the number so nobody mistakes
 * the default for a measurement. The diameter never reads
 * narrower than the cutter itself. */
export const DEFAULT_HOLDER_DIA_MM = 19.05;
export const DEFAULT_HOLDER_LENGTH_MM = 25.4;
export const DEFAULT_HOLDER_PROVENANCE =
  "default-unproven: 19.05 mm holder dia / 25.4 mm stickout assumed, not measured — record the real holder in the tool crib or toolplan.holder";

export function defaultHolder(toolDiaMm: number): ToolHolder {
  return {
    dia_mm: Math.max(DEFAULT_HOLDER_DIA_MM, toolDiaMm),
    length_mm: DEFAULT_HOLDER_LENGTH_MM,
    sources: { dia_mm: "default-unproven", length_mm: "default-unproven" },
  };
}

/** One crib entry. The id carries the diameter (EM6.35,
 * D2.25, BN6.35, BR6.35R2.00, VB90-6.35); native_label is the
 * compact native designation and must agree with dia_mm. */
export interface ToolCribEntry {
  id: string;
  kind: InventoryToolKind;
  dia_mm: number;
  native_label: string;
  notes?: string;
  feeds?: ToolCribFeeds;
  /** Recorded holder/shank dims (v428holdercollision). */
  holder?: HolderDims;
  /** Endmill-only flute direction (V4.21d). */
  flute?: FluteDirection | null;
  /** Bull-nose corner radius (required for kind bull-nose,
   * must match the R<rc> in the id). */
  corner_radius_mm?: number | null;
  /** V-bit included angle (required for kind v-bit, must
   * match the VB<angle> in the id). */
  angle_deg?: number | null;
  /** Radius-bit form radius (required for kind
   * radius-bit, must match the R<radius> in the id;
   * dia_mm is the major diameter and must exceed
   * 2*radius_mm). */
  radius_mm?: number | null;
  /** Thread-mill tooth pitch / tap pitch
   * (v428threadmilling, v428rigidtapping; required
   * for kinds thread-mill/tap, must match the
   * P<pitch> in the TM/TAP id). */
  pitch_mm?: number | null;
  /** Thread-mill/tap reach, tip to holder face
   * (v428threadmilling, v428rigidtapping; required
   * for kinds thread-mill/tap — reach is never
   * invented). */
  reach_mm?: number | null;
  /** T-slot/keyhole neck diameter (v428keyholeslot,
   * required for kind t-slot, must match the N<neck>
   * in the TS id; dia_mm is the head/cutter diameter). */
  neck_dia_mm?: number | null;
  /** T-slot/keyhole head (cutter) height (required
   * for kind t-slot, must match the H<height> in the
   * TS id). */
  head_height_mm?: number | null;
  /** T-slot head bottom above the tip (required for
   * kind t-slot; 0 = cutter at the tip, the keyhole
   * form — a raised head is named not flown). */
  head_bottom_mm?: number | null;
  /** Recorded neck length, cutter top to shank
   * (optional for kind t-slot: the retaining lip must
   * fit it when named; absent never invents it). */
  neck_length_mm?: number | null;
  /** Ogee/cove bit profile width (v428ogeeedge,
   * v428coveedge; required for kinds ogee/cove, must
   * match the W<width> in the OG/CV id; dia_mm is the
   * maximum diameter and must leave a positive bearing
   * radius dia/2 - width). */
  profile_width_mm?: number | null;
  /** Ogee/cove bit profile height (required for kinds
   * ogee/cove, must match the H<height> in the id). */
  profile_height_mm?: number | null;
  /** Ogee bit concave arc radius (required for kind
   * ogee — the form radii are recorded, never
   * invented). */
  concave_radius_mm?: number | null;
  /** Ogee bit convex arc radius (required for kind
   * ogee). */
  convex_radius_mm?: number | null;
  /** Bead bit bead radius (v428beadedge, required for
   * kind bead — the form radii are recorded, never
   * invented). */
  bead_radius_mm?: number | null;
  /** Bead bit quirk radius (required for kind bead;
   * 0 records a plain bead bit with no quirk groove). */
  quirk_radius_mm?: number | null;
  /** Thumbnail bit crown semi-axis across
   * (v428thumbnailedge, required for kind thumbnail
   * — the form profile is recorded, never
   * invented). */
  crown_a_mm?: number | null;
  /** Thumbnail bit crown semi-axis in height
   * (required for kind thumbnail). */
  crown_b_mm?: number | null;
  /** Thumbnail bit shoulder fillet radius (required
   * for kind thumbnail). */
  fillet_radius_mm?: number | null;
  /** Astragal bit top quirk radius (v428astragaledge,
   * required for kind astragal — the form profile is
   * recorded, never invented). */
  top_quirk_radius_mm?: number | null;
  /** Astragal bit bottom quirk radius (required for
   * kind astragal). */
  bottom_quirk_radius_mm?: number | null;
  /** Ovolo bit crown radius (v428ovoloedge,
   * required for kind ovolo). */
  crown_radius_mm?: number | null;
  /** Ovolo bit top fillet radius (v428ovoloedge,
   * required for kind ovolo — the form profile is
   * recorded, never invented). */
  top_fillet_radius_mm?: number | null;
  /** Ovolo bit bottom fillet radius (required for
   * kind ovolo). */
  bottom_fillet_radius_mm?: number | null;
  /** Scotia bit scoop radius (v428scotiaedge,
   * required for kind scotia). */
  scoop_radius_mm?: number | null;
  /** Cavetto bit arc radius + bottom fillet radius
   * (bottom_fillet_radius_mm above) + ledge/top-ledge/
   * top-band (v428cavettoedge, required for kind
   * cavetto — the form profile is recorded, never
   * invented). */
  arc_radius_mm?: number | null;
  ledge_mm?: number | null;
  top_ledge_mm?: number | null;
  top_band_mm?: number | null;
  /** Tonguegroove bit-set joint form
   * (v428tonguegrooveedge, required for kind
   * tonguegroove — the joint form is recorded,
   * never invented). */
  tongue_thickness_mm?: number | null;
  groove_width_mm?: number | null;
  tongue_protrusion_mm?: number | null;
  groove_depth_mm?: number | null;
  /** Fingerjoint bit-set joint form
   * (v428fingerjointedge, required for kind
   * fingerjoint — the joint form is recorded,
   * never invented; pitch_mm above carries the
   * band pitch). */
  pin_thickness_mm?: number | null;
  socket_width_mm?: number | null;
  pin_protrusion_mm?: number | null;
  socket_depth_mm?: number | null;
  pin_count?: number | null;
  pin_centre_offset_mm?: number | null;
  socket_centre_offset_mm?: number | null;
  /** Halflap bit-set joint form (v428halflapedge,
   * required for kind halflap — the joint form is
   * recorded, never invented). */
  lower_thickness_mm?: number | null;
  upper_thickness_mm?: number | null;
  lower_length_mm?: number | null;
  upper_length_mm?: number | null;
  /** Rabbet bit-set joint form (v428rabbetedge,
   * required for kind rabbet — the joint form is
   * recorded, never invented). */
  top_remaining_mm?: number | null;
  bottom_remaining_mm?: number | null;
  top_width_mm?: number | null;
  bottom_width_mm?: number | null;
  /** Bridle bit-set joint form (v428bridleedge,
   * required for kind bridle — the joint form is
   * recorded, never invented; corner_radius_mm
   * above carries the inner corner radius). */
  tenon_thickness_mm?: number | null;
  mortise_width_mm?: number | null;
  tenon_length_mm?: number | null;
  mortise_depth_mm?: number | null;
  tenon_segment_mm?: number | null;
  mortise_segment_mm?: number | null;
  /** Scotia bit top/bottom fillet radii ride
   * top_fillet_radius_mm / bottom_fillet_radius_mm
   * above (required for kind scotia — the form
   * profile is recorded, never invented). */
}

/** The crib file: {version, tools[]}. */
export interface ToolCrib {
  version: number;
  notes?: string;
  tools: ToolCribEntry[];
}

/** Where a plan tool field's value came from, when it is not
 * the planner default. "material-derived" (v428feedsspeeds):
 * derived from the material class chipload table — the
 * tool's feeds_derivation carries the provenance/clamps. */
export type ToolDefaultsSource = "crib" | "config" | "config-override" | "material-derived";

/** A per-tool config override (toolplan.tool_overrides[<id>]):
 * same fields as crib feeds plus holder dims, wins over
 * crib and global config. */
export interface ToolOverride extends ToolCribFeeds {
  holder?: HolderDims;
}

/** Resolved per-tool defaults for the planner: only fields a
 * crib/config/override supplied, with their sources. Absent
 * fields fall back to the planner defaults in make*. */
export interface ResolvedToolDefaults {
  feed_mm_s?: number;
  plunge_mm_s?: number;
  spindle_rpm?: number;
  stepdown_mm?: number;
  stepover_pct?: number;
  sources: Partial<Record<keyof ToolCribFeeds, ToolDefaultsSource>>;
  /** Holder dims a non-default source supplied, per field
   * (v428holdercollision): override > global config > crib.
   * Absent fields take the labelled default at plan time. */
  holder?: HolderDims;
  holder_sources?: Partial<Record<keyof HolderDims, HolderSource>>;
}

/** The shipped default crib (tool-crib.default.json, kept
 * byte-equal by test): the standard candidate endmills —
 * imperial 1/2..1/16 in plus metric fine 1.0/0.8/0.5 mm —
 * with NO feeds recorded. Absent feeds are the planner-
 * default formula, not proven feeds/speeds. */
export const DEFAULT_TOOL_CRIB: ToolCrib = {
  version: 1,
  notes:
    "Default tool crib: standard candidate endmills with no feeds recorded. " +
    "Absent feeds mean the planner-default formula — not proven feeds/speeds. " +
    "Record proven per-tool feeds in the home tools.json crib; config overrides win.",
  tools: [
    { id: "EM12.70", kind: "endmill", dia_mm: 12.7, native_label: "1/2in" },
    { id: "EM9.53", kind: "endmill", dia_mm: 9.525, native_label: "3/8in" },
    { id: "EM6.35", kind: "endmill", dia_mm: 6.35, native_label: "1/4in" },
    { id: "EM4.76", kind: "endmill", dia_mm: 4.7625, native_label: "3/16in" },
    { id: "EM3.17", kind: "endmill", dia_mm: 3.175, native_label: "1/8in" },
    { id: "EM1.59", kind: "endmill", dia_mm: 1.5875, native_label: "1/16in" },
    { id: "EM1.00", kind: "endmill", dia_mm: 1.0, native_label: "1.00 mm" },
    { id: "EM0.80", kind: "endmill", dia_mm: 0.8, native_label: "0.80 mm" },
    { id: "EM0.50", kind: "endmill", dia_mm: 0.5, native_label: "0.50 mm" },
  ],
};

const INCH_TO_MM = 25.4;
/** A tool id's diameter is written to two decimals; anything
 * within this of the id is a match (config-validate's rule). */
const DIA_TOLERANCE_MM = 0.01;

const ENTRY_KEYS = new Set([
  "id", "kind", "dia_mm", "native_label", "feeds", "notes", "flute",
  "corner_radius_mm", "angle_deg", "radius_mm", "holder",
  "pitch_mm", "reach_mm", "neck_dia_mm", "head_height_mm", "head_bottom_mm", "neck_length_mm",
  "profile_width_mm", "profile_height_mm", "concave_radius_mm", "convex_radius_mm", "bead_radius_mm", "quirk_radius_mm", "crown_a_mm", "crown_b_mm", "fillet_radius_mm", "top_quirk_radius_mm", "bottom_quirk_radius_mm", "crown_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm", "scoop_radius_mm", "arc_radius_mm", "ledge_mm", "top_ledge_mm", "top_band_mm", "tongue_thickness_mm", "groove_width_mm", "tongue_protrusion_mm", "groove_depth_mm", "pin_thickness_mm", "socket_width_mm", "pin_protrusion_mm", "socket_depth_mm", "pin_count", "pin_centre_offset_mm", "socket_centre_offset_mm", "lower_thickness_mm", "upper_thickness_mm", "lower_length_mm", "upper_length_mm", "top_remaining_mm", "bottom_remaining_mm", "top_width_mm", "bottom_width_mm", "tenon_thickness_mm", "mortise_width_mm", "tenon_length_mm", "mortise_depth_mm", "tenon_segment_mm", "mortise_segment_mm",
]);
const FEEDS_KEYS = new Set(["feed_mm_s", "plunge_mm_s", "spindle_rpm", "stepdown_mm", "stepover_pct"]);
const HOLDER_KEYS = new Set(["dia_mm", "length_mm"]);
const CRIB_KEYS = new Set(["version", "notes", "tools"]);

type Fail = (message: string) => never;

function cribFail(message: string): never {
  throw new CamwiseError("tool_crib_invalid", message, 1);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function checkKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  required: ReadonlySet<string>,
  where: string,
  fail: Fail,
): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.has(k)).sort();
  if (unknown.length > 0) {
    fail(`${where}: unknown key(s): ${unknown.join(", ")} — check for a typo; unknown keys are rejected, never ignored`);
  }
  const missing = [...required].filter((k) => !(k in obj)).sort();
  if (missing.length > 0) fail(`${where}: missing required key(s): ${missing.join(", ")}`);
}

/** The id forms a crib entry may carry, by kind. Returns the
 * diameter encoded in the id plus the kind-specific parameter
 * (bull-nose corner radius / V-bit angle) when present. */
const ID_FORMS: { re: RegExp; kind: InventoryToolKind; param?: "corner_radius_mm" | "angle_deg" | "radius_mm" | "pitch_mm" }[] = [
  { re: /^EM(\d+\.\d+)$/, kind: "endmill" },
  { re: /^D(\d+\.\d+)$/, kind: "drill" },
  { re: /^BN(\d+\.\d+)$/, kind: "ball-nose" },
  { re: /^BR(\d+\.\d+)R(\d+\.\d+)$/, kind: "bull-nose", param: "corner_radius_mm" },
  { re: /^VB(\d+(?:\.\d+)?)-(\d+\.\d+)$/, kind: "v-bit", param: "angle_deg" },
  { re: /^SD(\d+(?:\.\d+)?)-(\d+\.\d+)$/, kind: "spot-drill", param: "angle_deg" },
  { re: /^RM(\d+\.\d+)$/, kind: "reamer" },
  { re: /^TAP(\d+\.\d+)P(\d+\.\d+)$/, kind: "tap", param: "pitch_mm" },
  { re: /^RB(\d+\.\d+)R(\d+\.\d+)$/, kind: "radius-bit", param: "radius_mm" },
  { re: /^TM(\d+\.\d+)P(\d+\.\d+)$/, kind: "thread-mill", param: "pitch_mm" },
  { re: /^TS(\d+\.\d+)N(\d+\.\d+)H(\d+\.\d+)$/, kind: "t-slot" },
  { re: /^DV(\d+\.\d+)A(\d+(?:\.\d+)?)$/, kind: "dovetail", param: "angle_deg" },
  { re: /^CB(\d+\.\d+)$/, kind: "core-box" },
  { re: /^OG(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "ogee" },
  { re: /^CV(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "cove" },
  { re: /^BD(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "bead" },
  { re: /^TH(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "thumbnail" },
  { re: /^AS(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "astragal" },
  { re: /^OV(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "ovolo" },
  { re: /^SC(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "scotia" },
  { re: /^CA(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "cavetto" },
  { re: /^TG(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "tonguegroove" },
  { re: /^FJ(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "fingerjoint" },
  { re: /^HL(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "halflap" },
  { re: /^RA(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "rabbet" },
  { re: /^MT(\d+\.\d+)W(\d+\.\d+)H(\d+\.\d+)$/, kind: "bridle" },
];

function parseToolId(
  toolId: unknown,
  where: string,
  fail: Fail,
): {
  diaFromId: number; kind: InventoryToolKind; param?: number; paramKey?: string;
  tSlot?: { neck_dia_mm: number; head_height_mm: number };
  ogee?: { profile_width_mm: number; profile_height_mm: number };
} {
  if (typeof toolId === "string") {
    for (const form of ID_FORMS) {
      const m = form.re.exec(toolId);
      if (m === null) continue;
      if (form.kind === "v-bit" || form.kind === "spot-drill") {
        return { diaFromId: Number.parseFloat(m[2]!), kind: form.kind, param: Number.parseFloat(m[1]!), paramKey: form.param };
      }
      if (form.kind === "t-slot") {
        return {
          diaFromId: Number.parseFloat(m[1]!), kind: form.kind,
          tSlot: {
            neck_dia_mm: Number.parseFloat(m[2]!),
            head_height_mm: Number.parseFloat(m[3]!),
          },
        };
      }
      if (form.kind === "ogee" || form.kind === "cove" || form.kind === "bead" || form.kind === "thumbnail" || form.kind === "astragal" || form.kind === "ovolo" || form.kind === "scotia" || form.kind === "cavetto" || form.kind === "tonguegroove" || form.kind === "fingerjoint" || form.kind === "halflap" || form.kind === "rabbet" || form.kind === "bridle") {
        return {
          diaFromId: Number.parseFloat(m[1]!), kind: form.kind,
          ogee: {
            profile_width_mm: Number.parseFloat(m[2]!),
            profile_height_mm: Number.parseFloat(m[3]!),
          },
        };
      }
      if (form.param) {
        return { diaFromId: Number.parseFloat(m[1]!), kind: form.kind, param: Number.parseFloat(m[2]!), paramKey: form.param };
      }
      return { diaFromId: Number.parseFloat(m[1]!), kind: form.kind };
    }
  }
  return fail(
    `${where}: tool id ${JSON.stringify(toolId)} is not a crib tool id — expected EM<dia> (endmill), D<dia> (drill), BN<dia> (ball-nose), BR<dia>R<rc> (bull-nose), VB<angle>-<dia> (v-bit), SD<angle>-<dia> (spot-drill), RM<dia> (reamer), TAP<dia>P<pitch> (tap), RB<dia>R<radius> (radius-bit), TM<dia>P<pitch> (thread-mill) or TS<head>N<neck>H<height> (t-slot/keyhole) or DV<dia>A<angle> (dovetail) or CB<dia> (core-box) or OG<dia>W<width>H<height> (ogee) or CV<dia>W<width>H<height> (cove) or BD<dia>W<width>H<height> (bead) or TH<dia>W<width>H<height> (thumbnail) or AS<dia>W<width>H<height> (astragal) or OV<dia>W<width>H<height> (ovolo) or SC<dia>W<width>H<height> (scotia) or CA<dia>W<width>H<height> (cavetto) or TG<dia>W<width>H<height> (tonguegroove) or FJ<dia>W<width>H<height> (fingerjoint) or HL<dia>W<width>H<height> (halflap) or RA<dia>W<width>H<height> (rabbet) or MT<dia>W<width>H<height> (bridle), e.g. EM6.35`,
  );
}

const NATIVE_LABEL_RE = /^(\d+\/\d+)in$|^(\d+(?:\.\d+)?)\s*mm$/;

function checkNativeLabel(label: unknown, diaMm: number, where: string, fail: Fail): void {
  if (typeof label !== "string" || label.trim() === "") {
    fail(`${where}: 'native_label' must be a non-empty string, e.g. '1/4in' or '2.25 mm'`);
  }
  const match = NATIVE_LABEL_RE.exec((label as string).trim());
  if (match === null) {
    fail(`${where}: 'native_label' ${JSON.stringify(label)} is not a native designation — expected e.g. '1/4in' or '2.25 mm'`);
  }
  let labelledMm: number;
  if (match![1] !== undefined) {
    const [num, den] = match![1].split("/").map(Number);
    labelledMm = (num! / den!) * INCH_TO_MM;
  } else {
    labelledMm = Number.parseFloat(match![2]!);
  }
  if (Math.abs(labelledMm - diaMm) > DIA_TOLERANCE_MM) {
    fail(`${where}: 'native_label' ${JSON.stringify(label)} is ${labelledMm.toFixed(2)} mm but 'dia_mm' is ${diaMm} mm`);
  }
}

/** Validate one feeds/override block (shared shape). */
export function validateToolFeeds(value: unknown, where: string, fail: Fail): void {
  if (!isObj(value)) fail(`${where}: expected an object`);
  checkKeys(value, FEEDS_KEYS, new Set(), where, fail);
  for (const key of ["feed_mm_s", "plunge_mm_s", "stepdown_mm"] as const) {
    if (key in value && !(isNum(value[key]) && (value[key] as number) > 0)) {
      fail(`${where}: '${key}' must be a positive number, got ${JSON.stringify(value[key])}`);
    }
  }
  if ("spindle_rpm" in value) {
    const rpm = value["spindle_rpm"];
    if (!(typeof rpm === "number" && Number.isInteger(rpm) && rpm > 0)) {
      fail(`${where}: 'spindle_rpm' must be a positive integer, got ${JSON.stringify(rpm)}`);
    }
  }
  if ("stepover_pct" in value) {
    const pct = value["stepover_pct"];
    if (!(isNum(pct) && pct > 0 && pct <= 100)) {
      fail(`${where}: 'stepover_pct' must be > 0 and <= 100, got ${JSON.stringify(pct)}`);
    }
  }
}

/** Validate one holder block (crib entry, global config, or
 * per-tool override — one shape, v428holdercollision). Both
 * fields optional (partial recording merges per field), each
 * a positive number when present; an empty block records
 * nothing and refuses rather than silently defaulting. */
export function validateHolderDims(value: unknown, where: string, fail: Fail): void {
  if (!isObj(value)) fail(`${where}: holder must be an object {dia_mm, length_mm}`);
  checkKeys(value, HOLDER_KEYS, new Set(), `${where}: holder`, fail);
  if (!("dia_mm" in value) && !("length_mm" in value)) {
    fail(`${where}: holder records neither dia_mm nor length_mm — record a dimension or drop the holder block`);
  }
  for (const key of ["dia_mm", "length_mm"] as const) {
    if (key in value && !(isNum(value[key]) && (value[key] as number) > 0)) {
      fail(`${where}: holder '${key}' must be a positive number, got ${JSON.stringify(value[key])}`);
    }
  }
}

/** Validate one per-tool config override: feeds fields plus
 * an optional holder block. */
export function validateToolOverride(value: unknown, where: string, fail: Fail): void {
  if (!isObj(value)) fail(`${where}: expected an object`);
  const { holder, ...feeds } = value;
  validateToolFeeds(feeds, where, fail);
  if (holder !== undefined) validateHolderDims(holder, where, fail);
}

/** Validate one crib entry. `fail` maps the refusal onto the
 * caller's error name (tool_crib_invalid here; config_error
 * for the legacy tools.json loader in config-validate, which
 * shares this one definition). */
export function validateToolCribEntry(
  entry: Record<string, unknown>,
  where: string,
  fail: Fail,
  keyId?: string,
): void {
  checkKeys(entry, ENTRY_KEYS, new Set(["id", "kind", "dia_mm", "native_label"]), where, fail);
  const toolId = entry["id"];
  if (keyId !== undefined && toolId !== keyId) {
    fail(`${where}: entry id ${JSON.stringify(toolId)} does not match its key ${JSON.stringify(keyId)}`);
  }
  const { diaFromId, kind: expectedKind, param, paramKey, tSlot, ogee } = parseToolId(toolId, where, fail);
  const dia = entry["dia_mm"];
  if (!(isNum(dia) && dia > 0)) fail(`${where}: 'dia_mm' must be a positive number, got ${JSON.stringify(dia)}`);
  if (Math.abs((dia as number) - diaFromId) > DIA_TOLERANCE_MM) {
    fail(`${where}: tool ${toolId}: 'dia_mm' ${dia} does not match the diameter in its id (${diaFromId} mm) — the id is the diameter`);
  }
  const kind = entry["kind"];
  if (kind !== expectedKind) {
    fail(`${where}: tool ${toolId}: 'kind' must be ${JSON.stringify(expectedKind)} for its id, got ${JSON.stringify(kind)}`);
  }
  if (paramKey !== undefined) {
    const recorded = entry[paramKey];
    if (!isNum(recorded)) {
      fail(`${where}: tool ${toolId}: '${paramKey}' is required for a ${expectedKind} crib entry (the id carries it)`);
    }
    if (Math.abs((recorded as number) - param!) > DIA_TOLERANCE_MM) {
      fail(`${where}: tool ${toolId}: '${paramKey}' ${recorded} does not match its id (${param})`);
    }
  }
  if (expectedKind === "radius-bit") {
    const formR = entry["radius_mm"] as number;
    if (!(formR > 0) || (dia as number) <= 2 * formR) {
      fail(
        `${where}: tool ${toolId}: radius-bit dia_mm ${dia} must exceed 2*radius_mm ${2 * formR} mm ` +
          `(the major diameter leaves a positive minor/bearing diameter)`,
      );
    }
  } else if (expectedKind !== "cove" && "radius_mm" in entry && entry["radius_mm"] !== null && entry["radius_mm"] !== undefined) {
    fail(`${where}: tool ${toolId}: 'radius_mm' is a radius-bit/cove property — a ${expectedKind} has no form radius`);
  }
  if (expectedKind === "thread-mill" || expectedKind === "tap") {
    const reach = entry["reach_mm"];
    if (!(isNum(reach) && reach > 0)) {
      fail(`${where}: tool ${toolId}: 'reach_mm' is required for a ${expectedKind} crib entry (tip to holder face — reach is never invented)`);
    }
  } else {
    // Fingerjoint pitch_mm is the band pitch
    // (v428fingerjointedge), not a thread pitch.
    for (const k of ["pitch_mm", "reach_mm"] as const) {
      if (k === "pitch_mm" && expectedKind === "fingerjoint") continue;
      if (k in entry && entry[k] !== null && entry[k] !== undefined) {
        fail(`${where}: tool ${toolId}: '${k}' is a thread-mill/tap property — a ${expectedKind} has no thread pitch/reach`);
      }
    }
  }
  if (expectedKind === "t-slot") {
    for (const k of ["neck_dia_mm", "head_height_mm"] as const) {
      const recorded = entry[k];
      if (!isNum(recorded) || recorded <= 0) {
        fail(`${where}: tool ${toolId}: '${k}' is required for a t-slot crib entry (the id carries it — cutter/neck/height are never invented)`);
      }
      if (Math.abs((recorded as number) - tSlot![k]) > DIA_TOLERANCE_MM) {
        fail(`${where}: tool ${toolId}: '${k}' ${recorded} does not match its id (${tSlot![k]})`);
      }
    }
    const headBottom = entry["head_bottom_mm"];
    if (!isNum(headBottom) || headBottom < 0) {
      fail(`${where}: tool ${toolId}: 'head_bottom_mm' is required for a t-slot crib entry (0 = cutter at the tip; a raised head is recorded, never assumed)`);
    }
    if ((dia as number) <= (entry["neck_dia_mm"] as number)) {
      fail(`${where}: tool ${toolId}: t-slot head dia_mm ${dia} must exceed neck_dia_mm ${entry["neck_dia_mm"]} (the cutter is wider than its neck)`);
    }
    if ("neck_length_mm" in entry && entry["neck_length_mm"] !== null &&
        entry["neck_length_mm"] !== undefined) {
      const nl = entry["neck_length_mm"];
      if (!isNum(nl) || nl <= 0) {
        fail(`${where}: tool ${toolId}: 'neck_length_mm' must be a positive number, got ${JSON.stringify(nl)}`);
      }
    }
  } else if (expectedKind === "dovetail") {
    // Dovetail (v428dovetailgroove): angle_deg rides
    // the DV id (param check above); cutter height +
    // head bottom are recorded, never invented, and
    // the cutter must taper to a positive neck.
    const angle = entry["angle_deg"] as number;
    if (!(angle > 0) || angle >= 45) {
      fail(`${where}: tool ${toolId}: dovetail 'angle_deg' must be in (0, 45) degrees from vertical, got ${JSON.stringify(angle)}`);
    }
    const headHeight = entry["head_height_mm"];
    if (!isNum(headHeight) || headHeight <= 0) {
      fail(`${where}: tool ${toolId}: 'head_height_mm' is required for a dovetail crib entry (cutter height — never invented)`);
    }
    const headBottom = entry["head_bottom_mm"];
    if (!isNum(headBottom) || headBottom < 0) {
      fail(`${where}: tool ${toolId}: 'head_bottom_mm' is required for a dovetail crib entry (0 = cutter at the tip; a raised cutter is recorded, never assumed)`);
    }
    const neck = (dia as number) -
      2 * (headHeight as number) * Math.tan((angle * Math.PI) / 180);
    if (neck <= 0) {
      fail(`${where}: tool ${toolId}: dovetail cutter dia_mm ${dia} angle ${angle} deg height ${headHeight} mm tapers to no neck`);
    }
    for (const k of ["neck_dia_mm", "neck_length_mm"] as const) {
      if (k in entry && entry[k] !== null && entry[k] !== undefined) {
        fail(`${where}: tool ${toolId}: '${k}' is a t-slot property — a dovetail neck is derived from cutter/angle/height`);
      }
    }
  } else {
    for (const k of ["neck_dia_mm", "head_height_mm", "head_bottom_mm", "neck_length_mm"] as const) {
      if (k in entry && entry[k] !== null && entry[k] !== undefined) {
        fail(`${where}: tool ${toolId}: '${k}' is a t-slot property — a ${expectedKind} has no neck/head`);
      }
    }
  }
  if (expectedKind === "ogee" || expectedKind === "cove" || expectedKind === "bead" || expectedKind === "thumbnail" || expectedKind === "astragal" || expectedKind === "ovolo" || expectedKind === "scotia" || expectedKind === "cavetto" || expectedKind === "tonguegroove" || expectedKind === "fingerjoint" || expectedKind === "halflap" || expectedKind === "rabbet" || expectedKind === "bridle") {
    // Ogee (v428ogeeedge) / cove (v428coveedge):
    // profile width/height ride the OG/CV id; the form
    // radii are recorded, never invented; dia must leave
    // a positive bearing radius against the profile
    // width.
    for (const k of ["profile_width_mm", "profile_height_mm"] as const) {
      const recorded = entry[k];
      if (!isNum(recorded) || recorded <= 0) {
        fail(`${where}: tool ${toolId}: '${k}' is required for an ${expectedKind} crib entry (the id carries it — the form profile is never invented)`);
      }
      if (Math.abs((recorded as number) - ogee![k]) > DIA_TOLERANCE_MM) {
        fail(`${where}: tool ${toolId}: '${k}' ${recorded} does not match its id (${ogee![k]})`);
      }
    }
    const radiusKeys = expectedKind === "ogee"
      ? ["concave_radius_mm", "convex_radius_mm"] as const
      : expectedKind === "bead"
        ? ["bead_radius_mm", "quirk_radius_mm"] as const
        : expectedKind === "thumbnail"
          ? ["crown_a_mm", "crown_b_mm", "fillet_radius_mm"] as const
          : expectedKind === "astragal"
            ? ["bead_radius_mm", "top_quirk_radius_mm", "bottom_quirk_radius_mm"] as const
            : expectedKind === "ovolo"
              ? ["crown_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm"] as const
              : expectedKind === "scotia"
                ? ["scoop_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm"] as const
                : expectedKind === "cavetto"
                  ? ["arc_radius_mm", "bottom_fillet_radius_mm", "ledge_mm", "top_ledge_mm", "top_band_mm"] as const
                  : expectedKind === "tonguegroove"
                    ? ["tongue_thickness_mm", "groove_width_mm", "tongue_protrusion_mm", "groove_depth_mm"] as const
                    : expectedKind === "fingerjoint"
                      ? ["pin_thickness_mm", "socket_width_mm", "pin_protrusion_mm", "socket_depth_mm", "pin_count", "pitch_mm", "pin_centre_offset_mm", "socket_centre_offset_mm"] as const
                      : expectedKind === "halflap"
                        ? ["lower_thickness_mm", "upper_thickness_mm", "lower_length_mm", "upper_length_mm"] as const
                        : expectedKind === "rabbet"
                          ? ["top_remaining_mm", "bottom_remaining_mm", "top_width_mm", "bottom_width_mm"] as const
                        : expectedKind === "bridle"
                          ? ["tenon_thickness_mm", "mortise_width_mm", "tenon_length_mm", "mortise_depth_mm", "tenon_segment_mm", "mortise_segment_mm", "corner_radius_mm"] as const
                      : ["radius_mm"] as const;
    for (const k of radiusKeys) {
      const recorded = entry[k];
      if (!isNum(recorded) || recorded < 0 ||
          (k !== "quirk_radius_mm" && recorded <= 0)) {
        fail(`${where}: tool ${toolId}: '${k}' is required for an ${expectedKind} crib entry (the form radii are recorded, never invented)`);
      }
    }
    if (expectedKind === "fingerjoint" &&
        (!Number.isInteger(entry["pin_count"]) ||
          (entry["pin_count"] as number) < 2)) {
      fail(`${where}: tool ${toolId}: 'pin_count' must be an integer >= 2 for a fingerjoint crib entry (a single band is a tongue-and-groove joint, not a finger joint)`);
    }
    if (expectedKind === "bridle") {
      // Bridle (v428bridleedge): no bearing — the
      // disc runs contour loops inset by dia/2, so
      // dia/2 must equal the recorded corner radius
      // and dia must fit both segment widths.
      if (Math.abs((dia as number) / 2 -
            (entry["corner_radius_mm"] as number)) > 0.05 ||
          (dia as number) >= Math.min(
            entry["tenon_segment_mm"] as number,
            entry["mortise_segment_mm"] as number)) {
        fail(`${where}: tool ${toolId}: bridle dia_mm ${dia} does not fit corner_radius_mm ${entry["corner_radius_mm"]} / tenon_segment_mm ${entry["tenon_segment_mm"]} / mortise_segment_mm ${entry["mortise_segment_mm"]} (dia/2 must equal the corner radius and dia must fit the segment)`);
      }
    } else if ((dia as number) / 2 <= (entry["profile_width_mm"] as number)) {
      fail(`${where}: tool ${toolId}: ${expectedKind} dia_mm ${dia} leaves no bearing radius against profile_width_mm ${entry["profile_width_mm"]} (dia/2 must exceed the profile width)`);
    }
  } else {
    for (const k of ["profile_width_mm", "profile_height_mm", "concave_radius_mm", "convex_radius_mm", "bead_radius_mm", "quirk_radius_mm", "crown_a_mm", "crown_b_mm", "fillet_radius_mm", "top_quirk_radius_mm", "bottom_quirk_radius_mm", "crown_radius_mm", "top_fillet_radius_mm", "bottom_fillet_radius_mm", "scoop_radius_mm", "arc_radius_mm", "ledge_mm", "top_ledge_mm", "top_band_mm", "tongue_thickness_mm", "groove_width_mm", "tongue_protrusion_mm", "groove_depth_mm", "pin_thickness_mm", "socket_width_mm", "pin_protrusion_mm", "socket_depth_mm", "pin_count", "pin_centre_offset_mm", "socket_centre_offset_mm", "lower_thickness_mm", "upper_thickness_mm", "lower_length_mm", "upper_length_mm", "tenon_thickness_mm", "mortise_width_mm", "tenon_length_mm", "mortise_depth_mm", "tenon_segment_mm", "mortise_segment_mm"] as const) {
      if (k in entry && entry[k] !== null && entry[k] !== undefined) {
        fail(`${where}: tool ${toolId}: '${k}' is an ogee/cove/bead/thumbnail/astragal/ovolo/scotia/cavetto/tonguegroove/fingerjoint/halflap/rabbet/bridle property — a ${expectedKind} has no ogee/cove/bead/thumbnail/astragal/ovolo/scotia/cavetto/tonguegroove/fingerjoint/halflap/rabbet/bridle form profile`);
      }
    }
  }
  if ("flute" in entry) {
    const flute = entry["flute"];
    if (flute !== null && !isFluteDirection(flute)) {
      fail(`${where}: tool ${toolId}: 'flute' must be "up-cut", "down-cut" or "compression", got ${JSON.stringify(flute)}`);
    }
    if (flute !== null && flute !== undefined && kind !== "endmill") {
      fail(`${where}: tool ${toolId}: 'flute' is an endmill property — a ${String(kind)} has no flutes`);
    }
  }
  checkNativeLabel(entry["native_label"], dia as number, where, fail);
  if ("feeds" in entry) validateToolFeeds(entry["feeds"], `${where}: feeds`, fail);
  if ("holder" in entry) validateHolderDims(entry["holder"], where, fail);
  if ("notes" in entry && typeof entry["notes"] !== "string") {
    fail(`${where}: 'notes' must be a string`);
  }
}

/** Validate a parsed crib file ({version, tools[]}) and return
 * it normalized (entries in file order). Any defect refuses
 * tool_crib_invalid naming the entry — never a silent
 * invented tool. */
export function validateToolCrib(data: unknown, where = "tool crib"): ToolCrib {
  if (!isObj(data)) cribFail(`${where}: expected an object {version, tools[]}, got ${Array.isArray(data) ? "a list" : typeof data}`);
  checkKeys(data, CRIB_KEYS, new Set(["tools"]), where, cribFail);
  let version = 1;
  if ("version" in data) {
    const v = data["version"];
    if (!(typeof v === "number" && Number.isInteger(v) && v >= 1)) {
      cribFail(`${where}: 'version' must be an integer >= 1, got ${JSON.stringify(v)}`);
    }
    version = v as number;
  }
  if ("notes" in data && typeof data["notes"] !== "string") {
    cribFail(`${where}: 'notes' must be a string`);
  }
  const tools = data["tools"];
  if (!Array.isArray(tools)) cribFail(`${where}: 'tools' must be a list of crib entries`);
  const seen = new Set<string>();
  const out: ToolCribEntry[] = [];
  (tools as unknown[]).forEach((entry, index) => {
    const entryWhere = `${where}[${index}]`;
    if (!isObj(entry)) cribFail(`${entryWhere}: expected an object`);
    validateToolCribEntry(entry, entryWhere, cribFail);
    const id = entry["id"] as string;
    if (seen.has(id)) cribFail(`${where}: duplicate tool id ${JSON.stringify(id)}`);
    seen.add(id);
    out.push(entry as unknown as ToolCribEntry);
  });
  return {
    version,
    ...(typeof data["notes"] === "string" ? { notes: data["notes"] as string } : {}),
    tools: out,
  };
}

/** The crib recorded in a home dir's tools.json. Missing or
 * empty file = no crib recorded = DEFAULT_TOOL_CRIB. Legacy
 * shapes loadTools accepts (a bare list, {tools: {id: entry}})
 * normalize to the crib shape. Malformed JSON or an invalid
 * entry refuses tool_crib_invalid — the plan must not proceed
 * on a crib it cannot read. */
export function loadToolCrib(home: string): ToolCrib {
  const path = join(home, "tools.json");
  if (!existsSync(path)) return structuredClone(DEFAULT_TOOL_CRIB);
  let text: string;
  try {
    text = readFileSync(path, "utf-8");
  } catch (e) {
    return cribFail(`tools.json cannot be read: ${path}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (text.trim() === "") return structuredClone(DEFAULT_TOOL_CRIB);
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return cribFail(`tools.json: invalid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (data === null || data === undefined) return structuredClone(DEFAULT_TOOL_CRIB);
  if (Array.isArray(data)) {
    if (data.length === 0) return structuredClone(DEFAULT_TOOL_CRIB);
    return validateToolCrib({ version: 1, tools: data }, "tools.json");
  }
  if (isObj(data)) {
    if (Object.keys(data).length === 0) return structuredClone(DEFAULT_TOOL_CRIB);
    const tools = data["tools"];
    if (isObj(tools)) {
      const entries = Object.keys(tools).sort().map((key) => {
        const raw = tools[key];
        return isObj(raw) && !("id" in raw) ? { ...raw, id: key } : raw;
      });
      return validateToolCrib({ ...data, tools: entries }, "tools.json");
    }
    const crib = validateToolCrib(data, "tools.json");
    return crib.tools.length === 0 ? structuredClone(DEFAULT_TOOL_CRIB) : crib;
  }
  return cribFail(`tools.json: expected a list of tool entries or an object with a 'tools' key, got ${typeof data}`);
}

/** The crib from a snapshotted tools.json contents (rerun
 * reproduction: the snapshot is authoritative, never the live
 * home). Absent/invalid snapshot contents fall back to the
 * default crib — a pre-crib job planned on planner defaults,
 * and its rerun reproduces that; a NEW plan against an
 * invalid live crib refuses in loadToolCrib instead. */
export function cribFromSnapshotTools(contents: unknown): ToolCrib {
  try {
    if (isObj(contents) && Array.isArray(contents["tools"]) && (contents["tools"] as unknown[]).length > 0) {
      return validateToolCrib(contents, "tools.json (snapshot)");
    }
  } catch {
    // fall through to the default crib (see above)
  }
  return structuredClone(DEFAULT_TOOL_CRIB);
}

/** The config side of crib resolution: global toolplan values
 * plus per-tool overrides. explicit_keys names the toolplan
 * keys the config file actually set (resolveConfig records
 * them); absent, every key present on the object counts as
 * explicit (a hand-built/prefs cfg literal). feed/plunge are
 * explicit-by-value: null means unset. */
export interface CribConfigInput {
  feed_mm_s?: number | null;
  plunge_mm_s?: number | null;
  spindle_rpm?: number;
  stepdown_mm?: number;
  stepover_pct?: number;
  tool_overrides?: Record<string, ToolOverride>;
  /** Global holder override (toolplan.holder): wins over a
   * crib entry's holder, loses to a per-tool override. */
  holder?: HolderDims | null;
  explicit_keys?: string[];
}

const FEED_FIELDS = ["feed_mm_s", "plunge_mm_s", "spindle_rpm", "stepdown_mm", "stepover_pct"] as const;

/** Resolve per-tool defaults from crib + config. Returns a
 * map id -> defaults for every tool any source touched;
 * untouched tools are absent (planner defaults, byte-
 * identical plans). An override naming a tool in neither the
 * crib nor the default crib refuses tool_crib_unknown_tool. */
export function resolveToolDefaults(
  crib: ToolCrib,
  cfg: CribConfigInput,
): Record<string, ResolvedToolDefaults> {
  const known = new Set<string>([
    ...DEFAULT_TOOL_CRIB.tools.map((t) => t.id),
    ...crib.tools.map((t) => t.id),
  ]);
  const overrides = cfg.tool_overrides ?? {};
  for (const id of Object.keys(overrides)) {
    if (!known.has(id)) {
      throw new CamwiseError(
        "tool_crib_unknown_tool",
        `toolplan.tool_overrides names unknown tool ${JSON.stringify(id)} — it is in neither the tool crib (home tools.json) nor the default crib (${[...known].sort().join(", ")}); record the tool in the crib first, no tool is invented`,
        1,
      );
    }
    validateToolOverride(overrides[id], `toolplan.tool_overrides[${JSON.stringify(id)}]`, (m) => {
      throw new CamwiseError("config_error", m, 1);
    });
  }
  // Global holder override (hand-built cfg bypassing file
  // validation still refuses malformed dims by name).
  if (cfg.holder !== undefined && cfg.holder !== null) {
    validateHolderDims(cfg.holder, "toolplan", (m) => {
      throw new CamwiseError("config_error", m, 1);
    });
  }
  const explicit = new Set(cfg.explicit_keys ?? Object.keys(cfg));
  const globalConfig: ToolCribFeeds = {};
  if (typeof cfg.feed_mm_s === "number") globalConfig.feed_mm_s = cfg.feed_mm_s;
  if (typeof cfg.plunge_mm_s === "number") globalConfig.plunge_mm_s = cfg.plunge_mm_s;
  if (explicit.has("spindle_rpm") && typeof cfg.spindle_rpm === "number") globalConfig.spindle_rpm = cfg.spindle_rpm;
  if (explicit.has("stepdown_mm") && typeof cfg.stepdown_mm === "number") globalConfig.stepdown_mm = cfg.stepdown_mm;
  if (explicit.has("stepover_pct") && typeof cfg.stepover_pct === "number") globalConfig.stepover_pct = cfg.stepover_pct;

  const out: Record<string, ResolvedToolDefaults> = {};
  const ids = new Set<string>([...known, ...Object.keys(overrides)]);
  for (const id of ids) {
    const entry = crib.tools.find((t) => t.id === id);
    const resolved: ResolvedToolDefaults = { sources: {} };
    for (const field of FEED_FIELDS) {
      // Global config values apply to every tool, but only
      // materialize on tools the plan actually builds — the
      // map entry exists for all known ids; make* reads by id.
      let value: number | undefined;
      let source: ToolDefaultsSource | undefined;
      if (entry?.feeds?.[field] !== undefined) {
        value = entry.feeds[field];
        source = "crib";
      }
      if (globalConfig[field] !== undefined) {
        value = globalConfig[field];
        // Provenance for a global config value is recorded
        // only where it is news: feed/plunge (they displace
        // the planner formula) or where it displaces a crib
        // value. A global spindle/stepdown/stepover is a
        // setting already in the config snapshot — tagging
        // every tool with it would drown the crib/override
        // provenance the packet surfaces.
        source = field === "feed_mm_s" || field === "plunge_mm_s" || entry?.feeds?.[field] !== undefined
          ? "config"
          : undefined;
      }
      if (overrides[id]?.[field] !== undefined) {
        value = overrides[id]![field];
        source = "config-override";
      }
      if (value !== undefined) {
        resolved[field] = value;
        if (source !== undefined) resolved.sources[field] = source;
      }
    }
    // Holder dims (v428holdercollision), per field:
    // per-tool override > global config > crib entry. Fields
    // no source supplied stay absent here and take the
    // labelled default when the plan tool is built.
    const holder: HolderDims = {};
    const holderSources: Partial<Record<keyof HolderDims, HolderSource>> = {};
    for (const field of ["dia_mm", "length_mm"] as const) {
      let value: number | undefined;
      let source: HolderSource | undefined;
      if (entry?.holder?.[field] !== undefined) {
        value = entry.holder[field];
        source = "crib";
      }
      if (cfg.holder?.[field] !== undefined) {
        value = cfg.holder[field];
        source = "config";
      }
      if (overrides[id]?.holder?.[field] !== undefined) {
        value = overrides[id]!.holder![field];
        source = "config-override";
      }
      if (value !== undefined) {
        holder[field] = value;
        holderSources[field] = source;
      }
    }
    if (Object.keys(holder).length > 0) {
      resolved.holder = holder;
      resolved.holder_sources = holderSources;
    }
    if (FEED_FIELDS.some((f) => resolved[f] !== undefined) || resolved.holder) {
      out[id] = resolved;
    }
  }
  return out;
}
