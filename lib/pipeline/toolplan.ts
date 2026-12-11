// pipeline/toolplan.ts — tool planning (V4.5).
//
// Ports toolplan.py (BRA-12): the planner that recommends
// tools from standard sizes, ranks tool-set plans, and prices
// each layer with the estimators that mirror the toolpath
// generator move for move (ts/toolpaths.ts). The manifest
// holds more than one plan: Plan A (fastest), Plan B/C
// (fallbacks), plus the fastest finish variant when one
// exists — the finish plan buys sharp pocket corners at the
// cost of an extra tool change.
//
// A plan is a TOOL SET: endmills (0-2 sizes) plus, per
// distinct hole diameter, "drill it" or "bore it with an
// endmill". Enumerating tool sets (<= 46 sets x <= 4 drill
// modes) is cheap and exact — no per-layer combinatorial
// search. Cut order is dependency-aware (BRA-14) and the
// profile is ALWAYS last.
//
// The settings the planner reads are resolved once by the
// caller (toolplanSettings over the Python DEFAULTS) and
// passed in — planTools does not re-resolve. total_seconds
// is DERIVED (cutting + change), never stored — see
// planTotalSeconds (model/job.ts), the V4.3 rule.
import { pyRound, pyFormatFixed, fmt, DEGENERATE_SHRINK_CAP } from "../geometry/index.ts";
import {
  DEGENERATE_CONTOUR_SHARP_CAP,
  distToLoopExact,
  capLeadIn,
  dxfEntitiesToLoops,
  finishRasterToolpaths,
  groupLoopsByNesting,
  loopPoints,
  offsetLoop,
  offsetLoopAll,
  pointInLoop,
  segEnd,
  segPoints,
  segStart,
  stepDeeperRegions,
  stepOvercutOffsets,
} from "../geometry/index.ts";
import type {
  DxfEntity,
  FilledTrimRecord,
  FinishSurface,
  LeadInKeepOut,
  PocketNotch,
  Pt,
  Seg,
  StepDeeperRegion,
} from "../geometry/index.ts";
import {
  planTotalSeconds,
  type ChildOuterRecord,
  type LayerEstimate,
  type LayerOperation,
  type LoopRingFit,
  type OutlineSegRecord,
  type Plan,
  type PlanLayer,
  type PlanLayerTabs,
  type PlanTool,
  type PlannerSkip,
} from "../model/index.ts";
import type { CutDirection, GrainDirection, ToolplanConfig, ToolplanTabs, FluteDirection } from "../model/index.ts";
import {
  DESCRIPTOR_BBOX_SIDE_CAP_MM,
  DESCRIPTOR_COORD_CAP_MM,
  DESCRIPTOR_PERIM_CAP_MM,
  plausibleBbox,
  plausibleDescriptorArea,
  plausibleDescriptorPerim,
  plausibleRecordBox,
  plausibleRecordPerim,
  plausibleRecordPoint,
  sanitizeDescriptors,
} from "./descriptors.ts";
import { sanitizeVCarveStatsInPlace } from "./vcarve_stats_sanitize.ts";

const INCH_TO_MM = 25.4;

/** The simulator's rapid rate (ts/view3d/model.ts). */
export const RAPID_MM_S = 50.0;
/** Nominal horizontal traverse per approach rapid. Priced
 * once per operation inside the layer estimators (the true
 * approach from the previous operation's end is invisible
 * there) and netted back out by pricedTravelSeconds, which
 * prices the true inter-operation jump — so an isolated
 * est-vs-flown probe that excludes the first rapid stands
 * exactly APPROACH_MM/RAPID_MM_S over flown by construction
 * (v426bullrapidsystematic decision pin,
 * est_pocket_rapid_approach.test.ts; do not "fix" the
 * constant out of the estimators without removing the E3
 * netting in the same change). */
const APPROACH_MM = 10.0;
/** Bore rapid-down approach (V3.14 follow-up, item 1):
 * the standoff above the pocket floor at which a
 * rapid-down ends and the 1 mm plunge feed begins. Keep
 * in lockstep with ts/toolpaths.ts BORE_RAPID_APPROACH_MM. */
const BORE_RAPID_APPROACH_MM = 1.0;

/** The planner's resolved settings (toolplan.py settings()
 * over DEFAULTS). The _-prefixed keys are plan_tools'
 * private injections (part z-tops, the plan's layer set) —
 * set by planTools on its own copy, never by the caller. */
export interface ToolplanSettings {
  tool_change_seconds: number;
  max_overcut_mm_per_side: number;
  standard_endmills_in: number[];
  standard_endmills_mm: number[];
  feed_mm_s: number | null;
  plunge_mm_s: number | null;
  spindle_rpm: number;
  stepdown_mm: number;
  stepover_pct: number;
  tabs: ToolplanTabs;
  max_plans: number;
  max_endmill_ratio: number | null;
  max_endmill_floor_mm: number | null;
  finish_corners: boolean;
  finish_allowance_mm: number;
  max_corner_radius_mm: number | null;
  /** V4.15: the ball-nose diameter for sculpted-surface finishing (mm). */
  ball_nose_dia_mm: number;
  /** V4.15: the target scallop height for the finish raster (mm) — the stepover is sqrt(8*R*h). */
  ball_nose_scallop_mm: number;
  /** V4.21d: the flute direction the through-cut (profile) tools carry, or null for a
   * plain endmill (the default). Only the profile layers swap — pockets keep plain endmills. */
  through_cut_flute: FluteDirection | null;
  /** F11: the per-layer cut direction from the resolved config
   * (toolplanSettings' second argument). Absent/null = unconfigured:
   * planTools emits NO cut_direction key and the layer defaults to
   * climb in the generator — conditional emission, like grain. */
  cut_direction?: CutDirection | null;
  /** Sheet grain (v426grainfirstseg): ResolvedConfig.
   * grain_direction, carried like cut_direction so
   * estProfile can mirror the generator's grain flip
   * (decideLoopCutDirection) for the placed-0 diagonal.
   * Absent/null = no grain recorded, no flip. */
  grain_direction?: GrainDirection | null;
  _part_z_top?: Record<string, number>;
  _layer_names?: Set<string>;
  _layer_op?: Record<string, string>;
}

/** The Python DEFAULTS (toolplan.py): the settings a run
 * gets when the config names nothing. */
export const TOOLPLAN_DEFAULTS: ToolplanSettings = {
  // B24: a tool change costs its EFFECTIVE price (120 s wall
  // clock + the stop, swap and re-zero hassle — Brandon,
  // Nov 28, 2026: "my soul dies a little bit every time I
  // have to do a tool change"). The planner ranks by cutting
  // time + this per change, so a change is worth avoiding.
  tool_change_seconds: 300,
  // B24: the overcut a pocket/slot may take per side when a
  // tool already in the set is wider than its narrowest spot.
  max_overcut_mm_per_side: 1.0,
  standard_endmills_in: [0.5, 0.375, 0.25, 0.1875, 0.125, 0.0625],
  standard_endmills_mm: [1.0, 0.8, 0.5],
  feed_mm_s: null,
  plunge_mm_s: null,
  spindle_rpm: 20000,
  stepdown_mm: 3.0,
  stepover_pct: 40,
  tabs: { enabled: true, count: 4, length_mm: 5.0, thickness_mm: 3.0 },
  max_plans: 3,
  max_endmill_ratio: 1.0 / 6.0,
  max_endmill_floor_mm: 6.35,
  // V4.15: the default finish tool is a 1/4" ball-nose (the
  // size Brandon's VCarve 3D finishing uses — V4_SCOPE §18 Q2
  // still owes his actual diameters; the diameter is a config
  // setting, so a different bit is one line), and the scallop
  // target is 0.01 mm (a 0.504 mm stepover at R 3.175).
  ball_nose_dia_mm: 6.35,
  ball_nose_scallop_mm: 0.01,
  through_cut_flute: null,
  finish_corners: true,
  finish_allowance_mm: 0.5,
  max_corner_radius_mm: null,
};

/** Merge a config's toolplan over DEFAULTS (toolplan.py
 * settings(): shallow + the tabs sub-dict merged
 * separately). An explicit null overrides the default
 * with null (the cap fields); an absent field keeps the
 * default. */
export function toolplanSettings(
  cfg: ToolplanConfig,
  /** F11: the resolved cut direction (ResolvedConfig.cut_direction).
   * Carried onto the settings so planTools can emit it on every plan
   * layer; absent/null leaves the settings without the field. */
  cutDirection?: CutDirection | null,
  /** Sheet grain (v426grainfirstseg): ResolvedConfig.
   * grain_direction, carried like cutDirection so
   * estProfile can mirror the generator's grain flip;
   * absent/null leaves the settings without the field. */
  grainDirection?: GrainDirection | null,
): ToolplanSettings {
  const st: ToolplanSettings = { ...TOOLPLAN_DEFAULTS, tabs: { ...TOOLPLAN_DEFAULTS.tabs } };
  if (cutDirection !== undefined && cutDirection !== null) st.cut_direction = cutDirection;
  if (grainDirection !== undefined && grainDirection !== null) st.grain_direction = grainDirection;
  if (cfg.feed_mm_s !== undefined) st.feed_mm_s = cfg.feed_mm_s;
  if (cfg.finish_allowance_mm !== undefined) st.finish_allowance_mm = cfg.finish_allowance_mm;
  if (cfg.finish_corners !== undefined) st.finish_corners = cfg.finish_corners;
  if (cfg.max_corner_radius_mm !== undefined) st.max_corner_radius_mm = cfg.max_corner_radius_mm;
  if (cfg.max_plans !== undefined) st.max_plans = cfg.max_plans;
  if (cfg.plunge_mm_s !== undefined) st.plunge_mm_s = cfg.plunge_mm_s;
  if (cfg.spindle_rpm !== undefined) st.spindle_rpm = cfg.spindle_rpm;
  if (cfg.standard_endmills_in !== undefined) st.standard_endmills_in = cfg.standard_endmills_in;
  if (cfg.standard_endmills_mm !== undefined) st.standard_endmills_mm = cfg.standard_endmills_mm;
  if (cfg.stepdown_mm !== undefined) st.stepdown_mm = cfg.stepdown_mm;
  if (cfg.stepover_pct !== undefined) st.stepover_pct = cfg.stepover_pct;
  if (cfg.tool_change_seconds !== undefined) st.tool_change_seconds = cfg.tool_change_seconds;
  if (cfg.max_overcut_mm_per_side !== undefined) st.max_overcut_mm_per_side = cfg.max_overcut_mm_per_side;
  if (cfg.tabs !== undefined) st.tabs = { ...st.tabs, ...cfg.tabs };
  if (cfg.max_endmill_ratio !== undefined) st.max_endmill_ratio = cfg.max_endmill_ratio;
  if (cfg.max_endmill_floor_mm !== undefined) st.max_endmill_floor_mm = cfg.max_endmill_floor_mm;
  if (cfg.ball_nose_dia_mm !== undefined) st.ball_nose_dia_mm = cfg.ball_nose_dia_mm;
  if (cfg.ball_nose_scallop_mm !== undefined) st.ball_nose_scallop_mm = cfg.ball_nose_scallop_mm;
  if (cfg.through_cut_flute !== undefined) st.through_cut_flute = cfg.through_cut_flute;
  return st;
}

/** One layer as the planner reads it: the fields plan_tools
 * touches. PartManifestLayer and JobLayer both satisfy it
 * (JobLayer adds part; a per-part manifest layer has none —
 * then the tool-size cap does not apply, exactly as in
 * Python, where the dict lookup misses). */
export interface PlanInputLayer {
  layer: string;
  operation: LayerOperation;
  part?: string;
  start_depth: number;
  cut_depth: number;
  /** Pocket floor height above the stock bottom (B22) — pocket and facing layers. */
  floor_z?: number;
  centres?: [number, number][];
  diameter?: number;
  depends_on?: string;
  est: LayerEstimate;
  /** V4.15: the sculpted surface — present only on finish layers. */
  surface?: FinishSurface;
}

// ---------------------------------------------------------------------
// Python formatting the report / manifest.txt need
// ---------------------------------------------------------------------

/** Python's str(float): shortest round-trip, ".0" for
 * integral values ("30.0", "12.7", "0.5"). JS String()
 * drops the ".0" and writes 1-digit exponents ("1e-5"
 * vs Python's "1e-05") — both fixed here. */
export function pyStrFloat(x: number): string {
  if (!Number.isFinite(x)) return String(x);
  if (Object.is(x, -0)) return "-0.0";
  const s = String(x);
  const m = /^([\-0-9.]+)e([+-]?\d+)$/.exec(s);
  if (m) {
    const exp = Number(m[2]);
    const sign = exp < 0 ? "-" : "+";
    return `${m[1]}e${sign}${String(Math.abs(exp)).padStart(2, "0")}`;
  }
  if (s.includes(".")) return s;
  return `${s}.0`;
}

/** Python's f"{x:.{sig}g}" (significant digits, trailing
 * zeros stripped). Exact for the small values it formats
 * here (the tool-cap ratio, the wall allowance); the
 * exponent form for very large/small values is not
 * reproduced. */
export function pyFormatG(x: number, sig: number): string {
  if (x === 0) return "0";
  return String(Number(x.toPrecision(sig)));
}

/** 0.25 -> "1/4", 0.1875 -> "3/16" (toolplan.py inch_name:
 * Fraction(dia_in).limit_denominator(16)). */
export function inchName(diaIn: number): string {
  let bestP = 0;
  let bestQ = 1;
  let bestErr = Infinity;
  for (let q = 1; q <= 16; q++) {
    const p = Math.round(diaIn * q);
    const err = Math.abs(diaIn - p / q);
    if (err < bestErr - 1e-12) {
      bestErr = err;
      bestP = p;
      bestQ = q;
    }
  }
  const g = gcd(bestP, bestQ);
  return `${bestP / g}/${bestQ / g}`;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0 ? 1 : x;
}

/** itertools.combinations, in order: the index tuples in
 * lexicographic order. The enumeration order matters —
 * plan_tools dedupes and ranks stably, so an exact total
 * tie keeps the first-enumerated candidate. */
export function combinations<T>(arr: readonly T[], r: number): T[][] {
  if (r === 0) return [[]];
  if (r > arr.length) return [];
  const out: T[][] = [];
  const idx: number[] = Array.from({ length: r }, (_, i) => i);
  for (;;) {
    out.push(idx.map((i) => arr[i]!));
    let i = r - 1;
    while (i >= 0 && idx[i]! === arr.length - r + i) i--;
    if (i < 0) break;
    idx[i]!++;
    for (let j = i + 1; j < r; j++) idx[j]! = idx[j - 1]! + 1;
  }
  return out;
}

/** math.ceil(x - 1e-9): the nudge that keeps a
 * just-above-integer quotient (2.0000000001) from costing
 * an extra pass / peck / revolution. */
function ceilEps(x: number): number {
  return Math.ceil(x - 1e-9);
}

// ---------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------

/** All standard endmill diameters in mm (BRA-18): the
 * imperial set plus the fine-work metric set, merged,
 * deduped, sorted. */
export function standardEndmillSizesMm(st: ToolplanSettings): number[] {
  const sizes = new Set<number>();
  for (const i of st.standard_endmills_in) sizes.add(pyRound(i * INCH_TO_MM, 4));
  for (const d of st.standard_endmills_mm ?? []) sizes.add(pyRound(d, 4));
  return [...sizes].sort((a, b) => a - b);
}

export function makeEndmill(diaMm: number, st: ToolplanSettings): PlanTool {
  const diaIn = diaMm / INCH_TO_MM;
  let feed = st.feed_mm_s;
  if (feed === null) feed = Math.min(30.0, Math.max(8.0, 5.0 * diaMm));
  let plunge = st.plunge_mm_s;
  if (plunge === null) plunge = feed / 3.0;
  const stepdown = Math.min(st.stepdown_mm, 0.5 * diaMm);
  // Tool labels use the tool's native designation, compact:
  // an imperial endmill is "1/4in" — not "6.35 mm", not
  // "quarter-inch". Metric fine sizes are named in mm —
  // forcing 1.00 mm through the imperial fraction would
  // mislabel it 1/16" (1.59 mm). (Brandon, Nov 22.)
  const inchSizes = new Set(st.standard_endmills_in.map((i) => pyRound(i * INCH_TO_MM, 4)));
  const name = inchSizes.has(pyRound(diaMm, 4))
    ? `End Mill ${inchName(diaIn)}in`
    : `End Mill ${pyFormatFixed(diaMm, 2)} mm`;
  return {
    id: `EM${pyFormatFixed(diaMm, 2)}`,
    kind: "endmill",
    dia_mm: pyRound(diaMm, 4),
    name,
    feed_mm_s: pyRound(feed, 2),
    plunge_mm_s: pyRound(plunge, 2),
    spindle_rpm: Math.trunc(st.spindle_rpm),
    stepdown_mm: pyRound(stepdown, 3),
    stepover_mm: pyRound((diaMm * st.stepover_pct) / 100.0, 3),
    tool_number: 0,
  };
}

/** A fluted endmill (V4.21d) — the same tool as makeEndmill's,
 * with a flute direction recorded: "compression" is the
 * through-cut bit for plywood (up-cut at the tip, down-cut
 * above — clean faces top and bottom), "down-cut" the top-face
 * finish bit, "up-cut" the chip-evacuation bit. Built from
 * makeEndmill, so the feeds, stepdown and stepover are
 * identical by construction — the flute changes which tool
 * cuts, never the estimate (feeds/speeds do not model grain).
 * The id carries the flute (EC6.35 / EU6.35 / ED6.35) so a
 * plan can carry both a plain EM6.35 and a fluted 6.35 mm bit
 * without an id collision; the name states the flute, so the
 * report and the manifest name the bit on the shelf. */
export function makeFlutedEndmill(diaMm: number, flute: FluteDirection, st: ToolplanSettings): PlanTool {
  const plain = makeEndmill(diaMm, st);
  const prefix = flute === "compression" ? "EC" : flute === "up-cut" ? "EU" : "ED";
  const word = flute === "compression" ? "Compression" : flute === "up-cut" ? "Up-Cut" : "Down-Cut";
  return {
    ...plain,
    id: `${prefix}${pyFormatFixed(diaMm, 2)}`,
    flute,
    name: `${word} ${plain.name}`,
  };
}

/** A V-bit plan tool, from the layer's est (V4.16 slice B). The id
 * carries the angle and the diameter — VB90-6.35 — mirroring
 * EM6.35; no VB* convention existed in the repo before this.
 * Feeds mirror makeEndmill (settings feed or min(30, max(8,
 * 5*dia)); plunge feed/3; spindle from settings). The stepover
 * is the conventional 40% for the record — the generator's
 * flat-clearing step is ridge-derived (vcarveFlatRidgeStepMm),
 * not the plan stepover. */
export function makeVBitPlanTool(angleDeg: number, diaMm: number, st: ToolplanSettings): PlanTool {
  // Mirror the generator's makeVBit/checkDiameter
  // (v426vbitinfinityprecheck): a non-finite dia built a
  // VB90-Infinity tool whose dia/stepover serialize to null
  // and priced hMax = Infinity in estVCarve. The planner
  // pre-check refuses these forms with its named error
  // before reaching here; direct callers get the throw.
  if (typeof angleDeg !== "number" || !Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg >= 180) {
    throw new Error(`V-bit included angle must be in (0, 180) degrees (got ${angleDeg})`);
  }
  if (typeof diaMm !== "number" || !Number.isFinite(diaMm) || diaMm <= 0) {
    throw new Error(`tool diameter must be a positive finite number (got ${diaMm})`);
  }
  let feed = st.feed_mm_s;
  if (feed === null) feed = Math.min(30.0, Math.max(8.0, 5.0 * diaMm));
  let plunge = st.plunge_mm_s;
  if (plunge === null) plunge = feed / 3.0;
  return {
    id: `VB${angleDeg}-${pyFormatFixed(diaMm, 2)}`,
    kind: "v-bit",
    dia_mm: pyRound(diaMm, 4),
    angle_deg: angleDeg,
    name: `V-Bit ${angleDeg}° ${pyFormatFixed(diaMm, 2)} mm`,
    feed_mm_s: pyRound(feed, 2),
    plunge_mm_s: pyRound(plunge, 2),
    spindle_rpm: Math.trunc(st.spindle_rpm),
    stepdown_mm: pyRound(Math.min(st.stepdown_mm, 0.5 * diaMm), 3),
    stepover_mm: pyRound((diaMm * st.stepover_pct) / 100.0, 3),
    tool_number: 0,
  };
}

/** The flat-clearing endmill for a V-carve layer (V4.25 F1):
 * the largest standard endmill no wider than the V-bit, so the
 * strip it leaves is a V-bit strip-contour band away from the
 * boundary (the strip is a bit radius wide at most, and the flat
 * regimes overlap: the strip contours cover a flat up to 2R wide, the
 * endmill needs one at least 2 r_em wide, and r_em <= R). Null when no
 * standard endmill fits the bit (a bit narrower than the smallest
 * standard size) — the generator then falls back to the V-bit
 * contour family over the whole flat (F4 §4). The layer builder carries the choice in
 * est.flat_endmill_dia_mm; the planner builds the tool from it
 * (makeEndmill) and the generator looks it up in the chosen plan
 * by diameter. */
export function vcarveFlatEndmillDiaMm(vbitDiaMm: number, st: ToolplanSettings): number | null {
  const fitting = standardEndmillSizesMm(st).filter((d) => d <= vbitDiaMm + 1e-9);
  return fitting.length ? fitting[fitting.length - 1]! : null;
}

/** The ball-nose finishing tool (V4.15) — same feed/plunge
 * rules as makeEndmill (diameter-scaled), but the stepover is
 * the FINISH raster stepover from the scallop target
 * (sqrt(8*R*h)), not the pocket stepover_pct: a ball-nose
 * finishing at 40% stepover would leave a 0.6 mm scallop.
 * The id is BN<dia> (cf. EM<dia> for endmills, D<dia> for
 * drills); tool_number is assigned at plan assembly (0 here). */
export function makeBallNosePlanTool(diaMm: number, st: ToolplanSettings): PlanTool {
  const diaIn = diaMm / INCH_TO_MM;
  let feed = st.feed_mm_s;
  if (feed === null) feed = Math.min(30.0, Math.max(8.0, 5.0 * diaMm));
  let plunge = st.plunge_mm_s;
  if (plunge === null) plunge = feed / 3.0;
  const stepdown = Math.min(st.stepdown_mm, 0.5 * diaMm);
  const inchSizes = new Set(st.standard_endmills_in.map((i) => pyRound(i * INCH_TO_MM, 4)));
  const name = inchSizes.has(pyRound(diaMm, 4))
    ? `Ball Nose ${inchName(diaIn)}in`
    : `Ball Nose ${pyFormatFixed(diaMm, 2)} mm`;
  const R = diaMm / 2;
  const stepover = Math.min(Math.sqrt(8 * R * st.ball_nose_scallop_mm), 0.5 * diaMm);
  return {
    id: `BN${pyFormatFixed(diaMm, 2)}`,
    kind: "ball-nose",
    dia_mm: pyRound(diaMm, 4),
    name,
    feed_mm_s: pyRound(feed, 2),
    plunge_mm_s: pyRound(plunge, 2),
    spindle_rpm: Math.trunc(st.spindle_rpm),
    stepdown_mm: pyRound(stepdown, 3),
    stepover_mm: pyRound(stepover, 3),
    tool_number: 0,
  };
}

/** Bull-nose / corner-radius endmill (V4.17): the finish tool
 * for a pocket floor fillet — same diameter, feeds, stepdown
 * and stepover as the flat endmill it finishes after; only the
 * corner is rounded to cornerRadiusMm. The id carries the
 * radius (BR6.35R2.00) so two bull-noses of one diameter with
 * different radii never collide. Throws unless 0 < rc < R
 * (rc == R is a ball-nose, not a bull-nose — the planner never
 * emits that as a bull-nose). The generator derives the profile
 * from kind + corner_radius_mm (profileForPlanTool); the
 * planner never builds profile data itself. */
export function makeBullNosePlanTool(diaMm: number, cornerRadiusMm: number, st: ToolplanSettings): PlanTool {
  if (typeof cornerRadiusMm !== "number" || !Number.isFinite(cornerRadiusMm) || cornerRadiusMm <= 0 || cornerRadiusMm >= diaMm / 2) {
    throw new Error(`bull-nose corner radius must be in (0, ${diaMm / 2}) mm for a ${diaMm} mm tool (got ${cornerRadiusMm})`);
  }
  const diaIn = diaMm / INCH_TO_MM;
  let feed = st.feed_mm_s;
  if (feed === null) feed = Math.min(30.0, Math.max(8.0, 5.0 * diaMm));
  let plunge = st.plunge_mm_s;
  if (plunge === null) plunge = feed / 3.0;
  const stepdown = Math.min(st.stepdown_mm, 0.5 * diaMm);
  const inchSizes = new Set(st.standard_endmills_in.map((i) => pyRound(i * INCH_TO_MM, 4)));
  const diaName = inchSizes.has(pyRound(diaMm, 4))
    ? `${inchName(diaIn)}in`
    : `${pyFormatFixed(diaMm, 2)} mm`;
  return {
    id: `BR${pyFormatFixed(diaMm, 2)}R${pyFormatFixed(cornerRadiusMm, 2)}`,
    kind: "bull-nose",
    dia_mm: pyRound(diaMm, 4),
    corner_radius_mm: pyRound(cornerRadiusMm, 3),
    name: `Bull-Nose ${diaName} R${pyFormatFixed(cornerRadiusMm, 2)}`,
    feed_mm_s: pyRound(feed, 2),
    plunge_mm_s: pyRound(plunge, 2),
    spindle_rpm: Math.trunc(st.spindle_rpm),
    stepdown_mm: pyRound(stepdown, 3),
    stepover_mm: pyRound((diaMm * st.stepover_pct) / 100.0, 3),
    tool_number: 0,
  };
}

export function makeDrill(diaMm: number, st: ToolplanSettings): PlanTool {
  let plunge = st.plunge_mm_s;
  if (plunge === null) plunge = Math.min(10.0, Math.max(4.0, 1.5 * diaMm));
  const stepdown = Math.min(st.stepdown_mm, 0.5 * diaMm);
  return {
    id: `D${pyFormatFixed(diaMm, 2)}`,
    kind: "drill",
    dia_mm: pyRound(diaMm, 4),
    name: `Drill ${pyFormatFixed(diaMm, 2)} mm`,
    feed_mm_s: pyRound(plunge, 2),
    plunge_mm_s: pyRound(plunge, 2),
    spindle_rpm: Math.trunc(st.spindle_rpm),
    stepdown_mm: pyRound(stepdown, 3),
    stepover_mm: 0.0,
    tool_number: 0,
    peck: true,
  };
}

/** Passes to cut cut_mm at stepdown_mm (at least 1).
 * ceilEps, matching the generator's zLevels
 * (ceil(depth/stepdown - 1e-9)): a depth a hair over
 * k*stepdown flies k levels, so it prices k, not a phantom
 * (k+1)th contour (helical3d §4.4, v426passeseps). */
function passes(cutMm: number, stepdownMm: number): number {
  return Math.max(1, ceilEps(cutMm / Math.max(stepdownMm, 0.1)));
}

/** Effective rough stepdown for the pocket/profile
 * estimators (v426bullstepdown, helical3d §4.3): mirrors
 * toolpaths.ts toolEffectiveStepdownMm — a bull-nose rough
 * step is clamped to >= its corner radius so no torus ridge
 * survives below the finish's reach. Only buildPocket and
 * buildProfile clamp; buildFacing and the bore helix fly
 * raw stepdown, so estFacing/estBore deliberately do NOT
 * call this — a decision, not an oversight
 * (v426bullfacingclamp): facing/bore final passes set their
 * envelopes at any stepdown, so a clamp there would override
 * the configured engagement for no geometry gain; see
 * buildFacing / the bore helix and
 * bull_facing_bore_clamp.test.ts. The classification mirrors
 * the generator's
 * profile derivation (makeBullNose): only 0 < rc < R is a
 * bull-nose profile — rc == 0 normalises flat and rc == R
 * normalises ball-nose, both unclamped; a missing/non-finite
 * rc prices raw (the estimator stays total; the generator
 * refuses such a tool outright). */
function estStepdownMm(tool: PlanTool): number {
  const rc = tool.corner_radius_mm;
  if (
    tool.kind === "bull-nose" &&
    typeof rc === "number" &&
    Number.isFinite(rc) &&
    rc > 0 &&
    rc < tool.dia_mm / 2
  ) {
    return Math.max(tool.stepdown_mm, rc);
  }
  return tool.stepdown_mm;
}

/** Generator ring pitch for the pocket estimators
 * (v426bullmrrpitch, bullpitchisland §4.2): mirrors
 * toolpaths.ts pocketRings — pitch is the stepover capped at
 * the tool's floor radius when 0 < floorR < stepover (bull-nose
 * floor coverage, V4.17). Floor radius by kind, mirroring
 * toolFloorRadiusMm/profileForPlanTool: endmill/drill toolR;
 * bull-nose toolR - rc for finite rc in [0, toolR) (rc == 0
 * normalises flat), else 0 — absent/NaN/negative rc is refused
 * by the generator and rc == toolR is a ball-nose profile, so
 * the estimator invents no cap for any of them; ball-nose /
 * V-bit / T-slot floorR is 0, never capped. Planner endmills
 * step 40% of dia (0.8*toolR < floorR), so pitch == stepover
 * and production pricing is byte-identical; the cap binds only
 * stored/hand bull-nose or wide-stepover pocket tools. */
function estPocketPitchMm(tool: PlanTool, stepover: number): number {
  const toolR = tool.dia_mm / 2.0;
  let floorR = 0;
  if (tool.kind === "endmill" || tool.kind === "drill") {
    floorR = toolR;
  } else if (tool.kind === "bull-nose") {
    const rc = tool.corner_radius_mm;
    if (typeof rc === "number" && Number.isFinite(rc) && rc >= 0 && rc < toolR) {
      floorR = toolR - rc;
    }
  }
  return floorR > 0 && floorR < stepover ? floorR : stepover;
}

/** Hostile-tool guard for the non-pocket estimators
 * (v426esthostiletools, ringcounthostiletool §4.4): the
 * ring-count guard covered estPocket only, and its facing
 * dispatch sits deliberately before that guard, so
 * estFacing/estProfile/estFinish/estBore each guard at
 * their own entry (dispatch order unchanged; when the
 * pocket guard lands there is no double guard — facing
 * never reaches it). Forms mirror the ring-count slice:
 * dia non-finite/<=0 is null (price 0 — profileForPlanTool
 * refuses such a tool outright); dia/stepover clamp at
 * the 10000 sheet cap; stepover <=0/NaN prices the
 * generator form dia*0.4 (buildFacing/buildPocket
 * stepover>0 ? it : dia*0.4); feed/plunge/stepdown
 * non-finite price 0 into the existing Math.max(., 0.1)
 * floors (Math.max(NaN, 0.1) is NaN, so a hostile rate
 * poisoned every estimator) and clamp at 10000. The
 * sanitized copy flows to every sub-read (ramp length,
 * bull stepdown, clip proofs); the caller's tool is
 * never mutated. Legit tools (planner or stored) are
 * byte-identical: every field passes through unchanged. */
function guardedEstTool(tool: PlanTool): PlanTool | null {
  const dia = tool.dia_mm;
  if (typeof dia !== "number" || !Number.isFinite(dia) || dia <= 0) {
    return null;
  }
  const clampedDia = Math.min(dia, 10000);
  const rate = (v: number): number =>
    Number.isFinite(v) ? Math.min(v, 10000) : 0;
  return {
    ...tool,
    dia_mm: clampedDia,
    stepover_mm:
      tool.stepover_mm > 0
        ? Math.min(tool.stepover_mm, 10000)
        : clampedDia * 0.4,
    feed_mm_s: rate(tool.feed_mm_s),
    plunge_mm_s: rate(tool.plunge_mm_s),
    stepdown_mm: rate(tool.stepdown_mm),
  };
}

// ---------------------------------------------------------------------
// Estimators (mirror ts/toolpaths.ts move for move)
// ---------------------------------------------------------------------

/** Vertical air gap between this layer's part top and
 * clearance: the generator's clearance is max part z_top +
 * 5 mm, so the gap is 5 mm on a single-part job and
 * (max_z_top + 5) - z_top(part) on a multi-part job.
 * Without part z-tops the gap defaults to 5 mm (exact
 * for single-part jobs). */
function clearanceGapMm(layer: PlanInputLayer, st: ToolplanSettings): number {
  const zt = st._part_z_top ?? {};
  const part = layer.part;
  if (Object.keys(zt).length === 0 || part === undefined || !(part in zt)) {
    return 5.0;
  }
  return Math.max(...Object.values(zt)) + 5.0 - zt[part]!;
}

/** Descriptor-field plausibility (v426descriptorfields2,
 * swingdmaxnan §4.3 — the fields beside perimeter/area/bbox):
 * loop_count / depth_mm / min_width_mm / edge_ys_mm and the
 * island / child / notch records were unguarded, so a stored
 * or hand-written est could poison (NaN loop_count/depth),
 * throw (Infinity loop_count array length), explode (1e6
 * loops, 1e5 depth, 1e9 record perim), price negative
 * seconds (depth -100), add phantom raster lines (NaN
 * edge_y passes the bounds/dedupe gates), or admit any tool
 * (min_width Infinity fits). Same pattern as plausibleShrink:
 * finite and inside physical caps — loop_count 1..1000
 * (bench max 11 merged), depth 0..1000 (bench max 30, 1 m
 * stock), min_width 0<w<=10000 (bench max 99.5, 10 m sheet
 * side), record perim 0<p<=1e6 (1 km contour), record
 * bbox/start inside the sheet caps. Implausible prices the
 * absent-field fallback (1 loop, cut_depth, width 0 / bbox
 * min side, edge_y skipped, record ignored / island branch
 * fails safe to the MRR, notch not a ledge); legit prices
 * do not move. Producer-side sanitize is a separate slice
 * (v426descriptorsanitize); wall_gap_mm is v426boguswallgap. */
function plausibleLoopCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 1000;
}

/** Closed contours in this layer (the classifier counts
 * merged profile loops in est["loop_count"]; 1 when absent
 * or implausible). */
function loopCount(layer: PlanInputLayer): number {
  const v = layer.est.loop_count;
  return plausibleLoopCount(v) ? v : 1;
}

function plausibleDepth(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000;
}

/** The depth a consumer prices: est.depth_mm when plausible,
 * else the layer's cut_depth, else 0. */
function depthMm(layer: { est?: LayerEstimate; cut_depth: number }): number {
  if (plausibleDepth(layer.est?.depth_mm)) return layer.est.depth_mm;
  return plausibleDepth(layer.cut_depth) ? layer.cut_depth : 0;
}

/** The flat-clearing endmill dia a consumer prices/splices
 * (v426toolplanfloorflat, floorfilletguard §4.1): plausible
 * iff finite, > 0 and <= the V-bit dia (+1e-9, the producer
 * invariant — vcarveFlatEndmillDiaMm picks the largest
 * standard endmill no wider than the bit; the generator
 * guard caps the same way). A present-but-implausible dia
 * (NaN pricing NaN seconds, negative/zero at the feed
 * floor, > bit / huge inventing a plan tool and a change
 * the generator never flies) reads as absent: V-bit raster
 * rates, no spliced tool. A hostile V-bit dia itself makes
 * every flat dia implausible here; bounding the bit is a
 * separate residual. */
function plausibleFlatEndmillDia(v: unknown, vbitDiaMm: number): v is number {
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    v > 0 &&
    Number.isFinite(vbitDiaMm) &&
    v <= vbitDiaMm + 1e-9
  );
}

/** The floor-fillet radius a consumer plans on
 * (v426toolplanfloorflat): plausible iff finite, > 0, <=
 * the pocket depth span and <= 1000 — the generator
 * guard's caps (span/1000). The span is cut_depth, the
 * generator's zTop-floorZ; est.depth_mm is not the span
 * and a hostile value must not widen it (a fillet tangent
 * sits rc above the floor, past the span is an impossible
 * solid and a rough floor_stock above the layer top). A
 * present-but-implausible rc (past span, huge, string —
 * which crashed makeBullNosePlanTool) reads as absent:
 * sharp floor, no NOT-cut note, not a filleted layer (a
 * hostile sibling must not defeat the legit fillet
 * filter). Plausible-but-uncuttable (rc >= tool radius)
 * keeps its note at the call site. */
function plausibleFloorFilletRc(layer: PlanInputLayer): number | null {
  const v: unknown = layer.est.floor_fillet_radius_mm;
  const span = plausibleDepth(layer.cut_depth) ? layer.cut_depth : 0;
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= 1000 && v <= span + 1e-9
    ? v
    : null;
}

function plausibleMinWidth(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 && v <= DESCRIPTOR_BBOX_SIDE_CAP_MM;
}

/** The min width a consumer prices/selects on: the field when
 * plausible, else 0 (the absent-field form — no tool fits). */
function minWidthMm(est: LayerEstimate): number {
  return plausibleMinWidth(est.min_width_mm) ? est.min_width_mm : 0;
}

type Bbox = [number, number, number, number];

/** Finite, non-degenerate bbox (the estFinish/planner local
 * validBox form, hoisted for the shared host-inference
 * proof). */
function validBox(b: unknown): b is Bbox {
  return (
    Array.isArray(b) && b.length === 4 &&
    b.every((v) => typeof v === "number" && Number.isFinite(v)) &&
    b[2] > b[0] && b[3] > b[1]
  );
}

/** Nested-record consumer guard (nestedbboxsanitize §4.1,
 * v426nestedconsumerguard): stored-job replan without
 * layout/merge reaches the consumers below raw — the
 * descriptorfields2 record guards cover the filled/island
 * branches, but child-notch filling, loop_rings starts,
 * entry anchors, presence arms, and collapse fields read
 * hostile values directly (child notch orig 1e9 under-priced
 * the annulus 31.476 -> 21.343; loop_rings start 1e9 priced
 * 6.0e7 s; null/non-array nested lists threw). Caps mirror
 * descriptorfields2/descriptorsanitize (record box sides
 * <= 10000, |coords| <= 1e6, perim/orig <= 1e6), collapse
 * 0..10000 mirrors the classifier's 9999 never-collapses,
 * island_count integer 0..1000 mirrors loop_count, offset
 * |v| <= 4 mirrors loopOffsetDirMm's producer cap.
 * Implausible prices the absent-field fallback;
 * plausible-but-wrong stands; legit prices do not move. */
function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function plausibleCollapse(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 10000;
}

function plausibleIslandCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1000;
}

/** The island count a presence consumer reads: the field
 * when plausible, else the records present (a hostile
 * count beside real records still proves an island pocket;
 * a hostile count alone proves nothing). Attribution and
 * branch-admission consumers keep the raw equality — a
 * hostile count mismatches the records and prices no
 * island model / attribution, fail-safe to the MRR. */
function islandCountOf(e: LayerEstimate): number {
  if (plausibleIslandCount(e.island_count)) return e.island_count;
  return Array.isArray(e.islands) ? e.islands.length : 0;
}

/** An entry-anchor direction: outward is unit, offset is
 * fac*bisector capped at |v| = 4 by loopOffsetDirMm. */
function plausibleOffsetDir(v: unknown): v is [number, number] {
  return plausibleRecordPoint(v) && Math.hypot(v[0], v[1]) <= 4.01;
}

/** Smallest-area containing-box stabbing index
 * (v426stabbingindex): island -> child-host attribution
 * scanned every host per island, and distinct
 * near-duplicate hosts covering the island centre without
 * containing the island defeat identical-dedupe and
 * centre-cell grids (recordcountexplosion §4.1: the scan
 * stays linear per island). This is a kd-tree over the
 * host boxes' four sides with branch-and-bound: each node
 * carries the aggregate bounds (min x0/y0, max x1/y1 —
 * a node whose aggregates cannot contain the query box
 * holds no containing host) and the minimum host area
 * (a node that cannot beat the best containing host found
 * so far is pruned; ties keep the earliest host in input
 * order, the linear scan's strict-< rule). Split on the
 * widest-spread side at the median, leaves of <= 8.
 * Near-duplicate clusters separate by the side they fail,
 * so mixed-side failures prune in O(log m) nodes instead
 * of O(m) hosts per island; the worst case (an antichain
 * of hosts on the containment boundary) degrades to the
 * linear scan, never worse in order. Memory O(m) nodes.
 * Query semantics are exactly the scan's, float for float:
 * the leaf predicate is the scan's own form (inner >=
 * outer - tol, inner <= outer + tol — the rearranged
 * outer <= inner + tol differs at ulp boundaries), and
 * the aggregate prune is conservative in that same form
 * (a node is pruned only when its aggregate side, shifted
 * by tol exactly as the scan shifts a host side, already
 * excludes the query; IEEE subtraction/addition are
 * monotone, so no host in a pruned node can pass the
 * leaf). The optional wallGap is the planner scan's
 * second condition, likewise evaluated in its exact form
 * at the leaf (!(wallGap > min side gap + tol)) with a
 * conservative aggregate prune: every host's min side gap
 * is <= the min of the aggregate side gaps, so a node
 * whose aggregate bound already fails holds no host that
 * passes. Smallest area wins. */
type HostBbox = [number, number, number, number];
interface HostIndex<T> {
  query(inner: HostBbox, tol: number, wallGap?: number): T | null;
}
function buildHostIndex<T>(
  hosts: { box: HostBbox; value: T }[],
): HostIndex<T> {
  interface Entry { box: HostBbox; area: number; order: number; value: T }
  interface Node {
    minX0: number; minY0: number; maxX1: number; maxY1: number;
    minArea: number; minOrder: number;
    entries: Entry[] | null; left: Node | null; right: Node | null;
  }
  const build = (entries: Entry[]): Node => {
    let minX0 = Infinity, minY0 = Infinity;
    let maxX1 = -Infinity, maxY1 = -Infinity;
    let minArea = Infinity, minOrder = Infinity;
    const lo = [Infinity, Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity, -Infinity];
    for (const e of entries) {
      minX0 = Math.min(minX0, e.box[0]);
      minY0 = Math.min(minY0, e.box[1]);
      maxX1 = Math.max(maxX1, e.box[2]);
      maxY1 = Math.max(maxY1, e.box[3]);
      minArea = Math.min(minArea, e.area);
      minOrder = Math.min(minOrder, e.order);
      for (let d = 0; d < 4; d++) {
        lo[d] = Math.min(lo[d]!, e.box[d]!);
        hi[d] = Math.max(hi[d]!, e.box[d]!);
      }
    }
    const node: Node = {
      minX0, minY0, maxX1, maxY1, minArea, minOrder,
      entries: null, left: null, right: null,
    };
    let dim = 0;
    for (let d = 1; d < 4; d++) {
      if (hi[d]! - lo[d]! > hi[dim]! - lo[dim]!) dim = d;
    }
    if (entries.length <= 8 || hi[dim]! - lo[dim]! <= 0) {
      node.entries = entries;
      return node;
    }
    const sorted = [...entries].sort(
      (a, b) => a.box[dim]! - b.box[dim]! || a.order - b.order);
    const mid = sorted.length >> 1;
    node.left = build(sorted.slice(0, mid));
    node.right = build(sorted.slice(mid));
    return node;
  };
  const root = hosts.length > 0
    ? build(hosts.map((h, order) => ({
        box: h.box,
        area: (h.box[2] - h.box[0]) * (h.box[3] - h.box[1]),
        order, value: h.value,
      })))
    : null;
  return {
    query(inner: HostBbox, tol: number, wallGap?: number): T | null {
      if (root === null) return null;
      let best: Entry | null = null;
      const stack: Node[] = [root];
      while (stack.length > 0) {
        const node = stack.pop()!;
        // Conservative aggregate prune in the scan's
        // predicate form (see header): prune only when
        // no host in the node can pass the leaf.
        if (
          inner[0] < node.minX0 - tol || inner[1] < node.minY0 - tol ||
          inner[2] > node.maxX1 + tol || inner[3] > node.maxY1 + tol
        ) continue;
        if (wallGap !== undefined && wallGap > Math.min(
          inner[0] - node.minX0, node.maxX1 - inner[2],
          inner[1] - node.minY0, node.maxY1 - inner[3],
        ) + tol) continue;
        if (best !== null && (
          node.minArea > best.area ||
          (node.minArea === best.area && node.minOrder >= best.order)
        )) continue;
        if (node.entries !== null) {
          for (const e of node.entries) {
            if (
              inner[0] >= e.box[0] - tol && inner[1] >= e.box[1] - tol &&
              inner[2] <= e.box[2] + tol && inner[3] <= e.box[3] + tol &&
              (wallGap === undefined || !(wallGap > Math.min(
                inner[0] - e.box[0], e.box[2] - inner[2],
                inner[1] - e.box[1], e.box[3] - inner[3],
              ) + tol)) &&
              (best === null || e.area < best.area ||
                (e.area === best.area && e.order < best.order))
            ) best = e;
          }
        } else {
          // Visit the smaller-min-area child first so the
          // area bound prunes the sibling sooner.
          const l = node.left!, r = node.right!;
          if (l.minArea <= r.minArea) stack.push(r, l);
          else stack.push(l, r);
        }
      }
      return best === null ? null : best.value;
    },
  };
}

type IslandRec = NonNullable<LayerEstimate["islands"]>[number];
type ChildRec = NonNullable<LayerEstimate["child_outers"]>[number];

function plausibleIslandRecord(isl: IslandRec): boolean {
  return (
    isRecord(isl) &&
    plausibleRecordPerim(isl.perim_mm) &&
    plausibleRecordBox(isl.bbox_mm) &&
    plausibleRecordPoint(isl.start_mm) &&
    plausibleRecordPoint(isl.outward_mm) &&
    Math.abs(Math.hypot(isl.outward_mm[0], isl.outward_mm[1]) - 1) <= 0.01
  );
}

/** The island's validated wall reach (v426islandthickness-
 * field), or null when absent/bogus — no signal, consumers
 * price/refuse as today. Reach is a max where wall_gap_mm
 * is a min, so reach under the recorded gap is
 * inconsistent; reach past gap + island bbox diagonal is
 * geometrically impossible (every island point sits within
 * the diagonal of the gap-attaining boundary point), as is
 * reach past the loop bbox diagonal. Either earns no
 * signal: a bogus hairline claim never admits/prices a
 * clipped finish, a bogus thick claim never zeroes/refuses
 * a flown one. An understated reach inside those bounds is
 * unrefutable from stored fields and trusted as emitted,
 * the wall_gap trust model. */
function islandWallReach(
  isl: IslandRec,
  loopBb: [number, number, number, number] | null,
): number | null {
  const reach = isl.wall_reach_mm;
  if (typeof reach !== "number" || !Number.isFinite(reach) ||
      reach < 0 || reach > 10000) return null;
  const ib = isl.bbox_mm;
  if (!plausibleRecordBox(ib)) return null;
  const gap = isl.wall_gap_mm;
  const validGap = typeof gap === "number" && Number.isFinite(gap) && gap >= 0
    ? gap : null;
  if (validGap !== null && reach < validGap - 0.002) return null;
  const diag = Math.hypot(ib[2] - ib[0], ib[3] - ib[1]);
  const boundGap = validGap ?? (loopBb !== null
    ? Math.min(ib[0] - loopBb[0], loopBb[2] - ib[2], ib[1] - loopBb[1], loopBb[3] - ib[3])
    : null);
  if (boundGap !== null && reach > boundGap + diag + 0.002) return null;
  if (loopBb !== null &&
      reach > Math.hypot(loopBb[2] - loopBb[0], loopBb[3] - loopBb[1]) + 0.002) {
    return null;
  }
  return reach;
}

function plausibleChildRecord(c: ChildRec): boolean {
  return (
    isRecord(c) &&
    plausibleRecordPerim(c.perimeter_mm) &&
    plausibleRecordBox(c.bbox_mm) &&
    plausibleRecordPoint(c.start_mm) &&
    c.shrink !== null && c.shrink !== undefined
  );
}

/** Corner-angle plausibility (v426ringfeedangles,
 * nestedconsumerguard §4.3): corner_angles_deg's consumers —
 * ringFeedFactor and the island branch's circular/rectangular
 * admission — read the field raw, so a stored/hand-written est
 * could throw (non-array field: "not iterable" / "angles.every
 * is not a function"), charge by coercion (string "90" entries
 * price sqrt(2) and admit the rectangular island model),
 * charge through ringFeedFactor's all-lines check (a NaN entry
 * makes the tan sum NaN and Math.abs(NaN - shrink) > 0.05 is
 * false; a NaN last entry makes the factor itself NaN), charge
 * by periodic alias (-270 / 450 contribute 90's tan term), or
 * invent a circular outer ({length: 0} reads as []). The
 * classifier emits finite degrees in (0, 360] rounded to 3dp
 * ([] for a lone circle; mergeLayerEstimate already guards
 * both sides), so a field is plausible iff it is an array of
 * finite numbers in [0, 360] — 0 and 360 are the emission's
 * own 3dp roundings of a hairpin/reflex angle. No length cap:
 * the array is bounded by the input that carried it, unlike a
 * scalar count, and a large merged set is legit. Implausible
 * prices the absent-field fallback (factor 1.0, island MRR),
 * never [] — that would invent the circular model. */
function plausibleCornerAngles(v: unknown): v is number[] {
  return (
    Array.isArray(v) &&
    v.every(
      (a) => typeof a === "number" && Number.isFinite(a) && a >= 0 && a <= 360,
    )
  );
}

/** Bogus-wide recorded wall_gap_mm on a merged multi-loop
 * layer (recordedgapinfer §4.2, v426boguswiderecorded): the
 * v426boguswallgap clamp bound is the island's bbox side gap
 * against its HOST loop, but the planner clamped against the
 * merged bbox (recorded 20 = merged gap, host gap 4.5:
 * EM6.35 admitted full and silent) and estFinish read the
 * host ring only under complete loop_index attribution
 * (unattributed: priced full; generator flies the clean
 * loop only). One shared proof for both consumers, never
 * forked: per island whose recorded gap exceeds the proven
 * bound by more than the 3 dp slack, the host loop (or -1)
 * and the bound the effective gap clamps to. The host is
 * proven only by an attributed loop_index whose ring bbox
 * is plausible, inside the merged bbox, and contains the
 * island, or — loop_index absent, a bogus present index
 * never infers — by unique containment in exactly one ring
 * bbox with every ring bbox plausible inside the merged
 * bbox (a missing/bogus ring bbox cannot be excluded, so
 * it proves nothing). Ambiguous complete candidates prove
 * no host: the bound is the largest candidate gap, the
 * sound upper bound on the true gap whichever loop hosts
 * it, and the planner refuses whole when that clips. A
 * child-contained island's gap is to the child wall and
 * never resolves here. A consistent recorded gap (at or
 * under the host bound) is not this arm and returns
 * nothing — reentrant/narrow values are never clamped
 * away. */
interface BogusWideHost {
  /** Proven host loop index, or -1 (ambiguous candidates). */
  host: number;
  /** Effective-gap clamp bound (host gap, or largest
   * candidate gap when ambiguous), floored at 0. */
  boundGapMm: number;
}
function bogusWideRecordedHosts(
  layer: PlanInputLayer,
): Map<number, BogusWideHost> {
  const out = new Map<number, BogusWideHost>();
  const e = layer.est;
  const rings = e.loop_rings;
  const loops = e.loop_count;
  const merged = e.bbox_mm;
  if (
    rings === undefined || !plausibleLoopCount(loops) || loops < 2 ||
    rings.length !== loops || !plausibleRecordBox(merged)
  ) return out;
  type Bbox = [number, number, number, number];
  const inside = (inner: Bbox, outer: Bbox) =>
    inner[0] >= outer[0] - 0.002 && inner[1] >= outer[1] - 0.002 &&
    inner[2] <= outer[2] + 0.002 && inner[3] <= outer[3] + 0.002;
  const sideGap = (ib: Bbox, lb: Bbox) =>
    Math.min(ib[0] - lb[0], lb[2] - ib[2], ib[1] - lb[1], lb[3] - ib[3]);
  const ringBox = (i: number): Bbox | null => {
    const bb = rings[i]!.bbox_mm;
    return plausibleRecordBox(bb) && inside(bb, merged) ? bb : null;
  };
  const childBoxes = (e.child_outers ?? [])
    .map((c) => c.bbox_mm)
    .filter((cb): cb is Bbox =>
      plausibleRecordBox(cb) && inside(cb, merged) &&
      (cb[2] - cb[0]) * (cb[3] - cb[1]) <
        (merged[2] - merged[0]) * (merged[3] - merged[1]));
  (e.islands ?? []).forEach((isl, ii) => {
    const gap = isl.wall_gap_mm;
    const ib = isl.bbox_mm;
    if (
      typeof gap !== "number" || !Number.isFinite(gap) || gap < 0 ||
      !plausibleRecordBox(ib) || !inside(ib, merged) ||
      childBoxes.some((cb) => inside(ib, cb))
    ) return;
    if (isl.loop_index !== undefined) {
      // Attributed: the named host only, never reassigned.
      if (
        !Number.isInteger(isl.loop_index) ||
        isl.loop_index < 0 || isl.loop_index >= loops
      ) return;
      const lb = ringBox(isl.loop_index);
      if (lb === null || !inside(ib, lb)) return;
      const hostGap = sideGap(ib, lb);
      if (gap > hostGap + 0.002) {
        out.set(ii, { host: isl.loop_index, boundGapMm: Math.max(0, hostGap) });
      }
      return;
    }
    // Unattributed: every ring bbox must be usable, else a
    // loop that could host the island cannot be excluded.
    const candidates: { host: number; gapMm: number }[] = [];
    for (let i = 0; i < loops; i++) {
      const lb = ringBox(i);
      if (lb === null) return;
      if (inside(ib, lb)) candidates.push({ host: i, gapMm: sideGap(ib, lb) });
    }
    if (candidates.length === 0) return;
    const bound = Math.max(...candidates.map((c) => c.gapMm));
    if (gap <= bound + 0.002) return;
    out.set(ii, {
      host: candidates.length === 1 ? candidates[0]!.host : -1,
      boundGapMm: Math.max(0, bound),
    });
  });
  return out;
}

/** The ledge test (width < 2*toolR and mouth <= 2*toolR, the
 * generator's fillNarrowSlots criterion) on a plausible notch
 * record: hostile width/mouth/orig/bbox is not a ledge, so it
 * cannot poison or under-price the filled model. */
function isLedgeNotch(n: PocketNotch, toolR: number, perim?: number): boolean {
  return (
    isRecord(n) &&
    typeof n.width_mm === "number" && Number.isFinite(n.width_mm) && n.width_mm >= 0 &&
    typeof n.mouth_mm === "number" && Number.isFinite(n.mouth_mm) && n.mouth_mm >= 0 &&
    typeof n.orig_mm === "number" && Number.isFinite(n.orig_mm) &&
    n.orig_mm >= 0 && n.orig_mm <= DESCRIPTOR_PERIM_CAP_MM && n.orig_mm >= n.mouth_mm &&
    // Cross-field: orig is a portion of the host outline, so
    // it cannot reach the host perimeter (orig 1e5 on a
    // perim-100 pocket priced the filled model at 5.711
    // against 15.646 unfilled).
    (perim === undefined ||
      (typeof perim === "number" && Number.isFinite(perim) && n.orig_mm < perim)) &&
    plausibleRecordBox(n.bbox_mm) &&
    n.width_mm < 2 * toolR && n.mouth_mm <= 2 * toolR
  );
}

/** Ledge-set consistency (v426recordcountexplosion,
 * descriptorfields2 §4.3): a notch's orig_mm is a disjoint
 * segment of the outline (pocketNotches splices each found
 * notch out of the wire), so a legit ledge set satisfies
 * sum(orig) <= perimeter. A set past that (duplicated /
 * hostile records) is implausible AS A SET: the filled
 * model subtracts sum(orig - mouth) from the perimeter and
 * under-prices below the no-notch price (20 dup notches on
 * the 30x20 rect: 5.711 vs 15.646; child form vanishes the
 * finish contour 9.098 -> 5.879). Such a set prices the
 * absent-notch fallback. Child/island/loop_rings counts
 * get NO cap by contrast: they are geometry (a perforated
 * part legitimately carries 1000 contours, pricing linear
 * exact), and loop_count's 1000 cap already bounds merged
 * loops. Tolerance is the 3 dp rounding pattern (per-record
 * orig + merged perimeter). */
function plausibleLedgeSet(ledges: PocketNotch[], perim: number): boolean {
  if (!Number.isFinite(perim) || perim < 0) return false;
  let sum = 0;
  for (const n of ledges) sum += n.orig_mm;
  return sum <= perim + 0.0015 * ledges.length + 0.001;
}

/** A loop_rings record's filled flag under the same set
 * guard: an inconsistent notch set does not claim the ring
 * fills (kept-ring / tail / march consumers). */
function ringFilled(r: LoopRingFit, toolR: number): boolean {
  const ledges = (Array.isArray(r.notches) ? r.notches : []).filter((n) => isLedgeNotch(n, toolR));
  return ledges.length > 0 && plausibleLedgeSet(ledges, r.perim_mm);
}

/** The vanishing-loop proof shared by the finish readers
 * (v426malformednotchasym, vanishislandcompose §4.1): a loop
 * vanishes at this tool iff its collapse_mm is in [0, toolR]
 * and no ledge notch fills it. Malformed notch entries prove
 * nothing either way — the main flat/helical readers always
 * stood on a null / non-object / non-finite-width-or-mouth
 * entry, while the island reader ignored such entries and
 * dropped the island on the mere absence of a well-formed
 * ledge (its isLedgeNotch test also demands orig_mm/bbox the
 * main readers never read, so a ledge width/mouth with a
 * bogus orig/bbox priced the main loop and dropped its
 * island: A 14.975389 / G 18.044201 against the legit-ledge
 * 19.154090 / 23.018523). One proof for all three readers:
 * notches must be an array whose every entry is an object
 * with finite width_mm/mouth_mm, none filled by the
 * width/mouth test alone. Legit forms (absent, wide,
 * huge-finite, ledge) are unchanged; hostile collapse values
 * are no proof. The child-host form keeps childFilledPerim's
 * separate no-signal semantics (its main and island readers
 * already share that one test). */
function vanishingProven(collapse: unknown, notches: unknown, toolR: number): boolean {
  if (!Array.isArray(notches)) return false;
  if (
    !notches.every(
      (n) =>
        n !== null && typeof n === "object" &&
        Number.isFinite(n.width_mm) && Number.isFinite(n.mouth_mm),
    )
  ) return false;
  const filled = notches.some(
    (n) => n.width_mm < 2 * toolR && n.mouth_mm <= 2 * toolR,
  );
  return (
    !filled &&
    typeof collapse === "number" &&
    Number.isFinite(collapse) &&
    collapse >= 0 &&
    collapse <= toolR
  );
}

function isThroughCut(layer: PlanInputLayer): boolean {
  return layer.layer.includes("THROUGH_CUT");
}

/** Intermediate trim regime (shrinklarge §4.1,
 * v426trimcapcensus): linear ring-0 positive but already
 * trimmed (60x40 pocket + spike half-width 1: shrink 64.131,
 * EM6.35 price 9.529 vs Steiner form 75.797) still
 * under-prices. The proposed cap shrink <= perim/collapse was
 * censused (34 shapes x 4 offsets, battery_v426trimcapcensus
 * §0) and rejected: legit tangential shapes sit at
 * shrink/cap 1.000-1.002 and non-tangential legit shapes at
 * 0.11-0.98 (cap vacuous, never harmful there), but
 * collapse_mm is pinch-collapse of the non-trimming
 * offsetLoop — not inradius — and is non-monotonic in spike
 * width (half-width 0.5/1/2/3/5: collapse 14.862/6.294/
 * 14.287/9.901/5.902), so the capped price closes 13% of the
 * gap at half-width 1 (18.453), never bites at half-width 3
 * (cap 25.684 > shrink 24.380), and applied before the
 * shrinklarge Steiner crossing fallback it would pre-empt it
 * (49.253 instead of 75.436). No cap here. The fix needs
 * d-aware inputs the est does not carry — classifier-emitted
 * trim-event distance / post-trim shrink (piecewise-linear
 * P(d)) — pinned in shrink_trim_cap_census.test.ts. */

/** Degenerate-shrink guard (estprofileshrink §4.2,
 * v426shrinkguard): loopShrink explodes on a hairpin loop
 * (turn ~pi: 2*tan(run/2) reads ~7e15 on kookabus P02);
 * emission now stops at the source (loopShrink emits Steiner
 * 2*pi past DEGENERATE_SHRINK_CAP, v426degenerateshrinkemit),
 * but stored / hand-written ests can still carry the exploded
 * value, merge summing it across wires — so every shrink
 * consumer still guards through here. A
 * shrink is plausible iff finite, non-negative (loopShrink
 * is abs-valued), and at most 1000 per loop: a single
 * corner contributes 2*cot(theta/2), so 1000 is a
 * 0.23-degree interior angle — a hairpin sliver the linear
 * offset model cannot price, not a corner. The largest
 * stored bench shrink is 88 over 11 loops and the largest
 * single-loop pin 11.657, so the cap has ~85x headroom and
 * no legit price moves; a plausible-but-large shrink (an
 * acute spike, 100-1000/loop) stays plausible — its
 * consumers fall back to Steiner only where the linear
 * ring-0 length is non-positive yet a ring is proven to
 * form (trimmedShrinkFactor, v426shrinklarge). An
 * implausible shrink prices as the Steiner factor 2*pi per
 * loop — the fallback estFinish already took — never as
 * the exploded value (which zeroed estPocket through its
 * no-ring guard and clamped island/filled ring lengths to
 * 0) and never negative/non-finite (stored/hand-written
 * ests). */
function plausibleShrink(shrink: number | null | undefined, loops = 1): shrink is number {
  return (
    typeof shrink === "number" &&
    Number.isFinite(shrink) &&
    shrink >= 0 &&
    shrink <= DEGENERATE_SHRINK_CAP * Math.max(1, loops)
  );
}

/** The shrink factor a consumer prices: the classifier's
 * shrink when plausible, else Steiner 2*pi per loop.
 *
 * Stored-est shrink census (v426storedshrinkcensus,
 * storedestfallback §4.1): the five stored bench THROUGH_CUT
 * layers predate the shrink field, so estProfile/estFinish
 * price them Steiner per loop. Fresh-classify shrink (check
 * mode on the bench STEPs) reads machined 8, eight P04 8,
 * eight P06 6.283 (circle, Steiner exact), kookabus P02 26.97
 * over 4 wires (Steiner 25.133; the hairpin wires no longer
 * explode at emission) and P03 8 — factor deltas 1.717 /
 * 1.717 / 0 / 1.837 / 1.717. Injecting only the fresh shrink
 * into the stored jobs and re-planning moves every plan:
 * machined -1.3 s, eight_parts -0.7 s, kookabus -4.5 s on
 * Plan A (container / real_container_auto have no THROUGH_CUT
 * layer), an order of magnitude past the contour side's
 * <= 0.2 s (outerContourPerim). No pricing change here: the
 * stored descriptor (perimeter / min width / loops) does not
 * determine the shrink, and deriving one would invent
 * geometry. The fallback stands until the parent-owned
 * fixture regen, which now has a measured payoff and
 * backfills shrink, loop_rings, loops and kookabus P02's
 * phantom-chord perimeter (stored 83.294, fresh 57.84)
 * together; re-pins then are measured on the regenerated
 * fixtures, never copied from the shrink-only simulation
 * (stored_shrink_census.test.ts pins the census). */
function shrinkFactor(shrink: number | null | undefined, loops = 1): number {
  return plausibleShrink(shrink, loops) ? shrink : 2 * Math.PI * Math.max(1, loops);
}

/** Filleted-tip arc-vanish add-back at offset d
 * (v426hairpintipouter, hairpinfilletedtip §4.3): a convex
 * tangent arc's miter term in the shrink is 2*tan(theta/2),
 * but the flown inward contour shrinks the arc by its sweep
 * theta while it survives and miters at the virtual sharp
 * corner once it vanishes, so the linear form under-prices
 * by (2*tan(theta/2) - theta) * min(d, r) per arc — exact
 * at every flown offset measured (rounded rect r2 ring
 * 54.600 vs linear 51.166 at d 3.175; filleted spike hw5
 * 70.347 vs 64.999, capped at r past d 1). The add-back
 * applies only on the plausible-shrink baseline it corrects
 * and only while that baseline is positive (a vanished
 * ring/contour stays vanished — the spike's d 8.255 ring
 * past collapse 6.404 must not resurrect); an absent,
 * malformed, or implausible tip_arcs (sweep outside (0, pi),
 * non-positive/absurd radius, total add-back past the
 * perimeter — a valid fillet's add-back is bounded by its
 * tangent lengths, inside the perimeter) is no signal and
 * prices as before. Shared by the parent pocket rings,
 * through-cut and finish contours, and the island branch's
 * ring sets; the child finish contour is the filletedtip
 * slice's consumer. */
function tipArcDelta(
  tips: [number, number][] | undefined,
  d: number,
  perim: number,
): number {
  if (!Array.isArray(tips) || tips.length === 0 || tips.length > 64) return 0;
  if (!(d > 0) || !Number.isFinite(d)) return 0;
  let delta = 0;
  for (const entry of tips) {
    const theta = Array.isArray(entry) ? entry[0] : undefined;
    const r = Array.isArray(entry) ? entry[1] : undefined;
    if (
      typeof theta !== "number" || !Number.isFinite(theta) ||
      theta === 0 || !(theta > -Math.PI) || !(theta < Math.PI) ||
      typeof r !== "number" || !Number.isFinite(r) || !(r > 0) || r > 1000
    ) {
      return 0;
    }
    delta += (2 * Math.tan(theta / 2) - theta) * (theta > 0 ? Math.min(d, r) : d);
  }
  return Number.isFinite(delta) && Math.abs(delta) <= perim ? delta : 0;
}

/** One loop's linear shrink contour at offset d plus the
 * tip-arc add-back on a positive plausible baseline. */
function shrunkContourLen(
  perim: number,
  shrink: number | null | undefined,
  d: number,
  tips: [number, number][] | undefined,
  loops = 1,
): number {
  const linear = perim - shrinkFactor(shrink, loops) * d;
  if (linear > 0 && plausibleShrink(shrink, loops)) {
    return linear + tipArcDelta(tips, d, perim);
  }
  return linear;
}

/** Contour-factor plausibility (v426sharpcensus, shrinkguard
 * §4.3): contour_sharp/contour_round share shrink's miter-sum
 * form — sharp sums 2*tan(turn/2) over every junction
 * (signed: a pointed-slit outline reads -59988, a spike
 * +200004), round sums theta+2*tan(theta/2) over convex
 * line-line junctions (never negative). Their only consumers
 * are estFacing's contour and outerContourPerim; unguarded,
 * estFacing clamped a spike's contour to 0 when its tip join
 * gated off, exploded on a slit's negative sharp, and priced
 * NaN on non-finite fields, while outerContourPerim's
 * exact > 0 check let a huge negative factor at large perim
 * under-price (sharp -2000, perim 10000). Same cap as shrink:
 * 1000 per loop (a corner term of 1000 is a 0.23-degree
 * hairpin sliver; the largest pins read sharp 16 / round
 * 28.566 merged), merged caps scaling with loop_count.
 * Implausible prices the absent-field fallback (facing
 * contour perim - 2*pi*toolR, outer Steiner per loop). Only
 * charged forms guard: scalar round under joins and gated-off
 * join/kink terms are not charged and keep their prices.
 * Emission is capped at source past the same bound
 * (contourFactors emits the Steiner tuple,
 * v426sharpsourcecap); this guard stands for stored /
 * hand-written ests and the round-only serrated form. */
function plausibleSharp(sharp: number | null | undefined, loops = 1): sharp is number {
  return (
    typeof sharp === "number" &&
    Number.isFinite(sharp) &&
    Math.abs(sharp) <= DEGENERATE_CONTOUR_SHARP_CAP * Math.max(1, loops)
  );
}

function plausibleRound(round: number | null | undefined, loops = 1): round is number {
  return (
    typeof round === "number" &&
    Number.isFinite(round) &&
    round >= 0 &&
    round <= DEGENERATE_CONTOUR_SHARP_CAP * Math.max(1, loops)
  );
}

/** A stored direction pair (offset_mm / outward_mm) a reader
 * may index: exactly two finite numbers. Bogus stored/hand
 * values (null, a string, wrong length, non-finite) price as
 * the absent field at every offset_mm reader — never a throw
 * (null[0]) and never a NaN anchor (v426tabbedcoincidentstart
 * fix round: the coincident-skip guard checked !== undefined
 * only, so offset_mm: null crashed estProfile where base,
 * which never read the field there, priced it fine). */
function finitePair(v: unknown): v is [number, number] {
  return Array.isArray(v) && v.length === 2 && Number.isFinite(v[0]) && Number.isFinite(v[1]);
}

/** Descriptor copy array guard (v426copyarrayguard,
 * facingvnotchcopy battery §4.2): the fixFacingLayers
 * sibling copies spread/mapped the profile record raw, so
 * a hostile non-array stored value threw (number/object)
 * or spread a string into invented char entries. A
 * non-array record copies as absent, non-array entries
 * drop with legit siblings standing, values copy raw
 * (consumers guard degenerate forms), and an empty result
 * stays absent matching conditional emission — the
 * V-notch copy's shape. Legit records byte-identical,
 * entries deep-copied, never aliased. */
function copyTupleRecords<T extends readonly unknown[]>(
  v: readonly T[] | null | undefined,
): T[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v
    .filter((r): r is T => Array.isArray(r))
    .map((r) => [...r] as unknown as T);
  return out.length ? out : undefined;
}

/** edge_ys_mm copy: finite numbers only (a string/NaN
 * entry would coerce/poison downstream line pricing). */
function copyFiniteNumbers(v: unknown): number[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter(
    (n): n is number => typeof n === "number" && Number.isFinite(n),
  );
  return out.length ? out : undefined;
}

/** facing_outlines_mm copy: positional per outline, so
 * all-or-nothing — any malformed outline/seg drops the
 * whole field (the chord fallback) rather than shifting
 * outline order against the generator. */
function copyFacingOutlines(
  v: unknown,
): PlanInputLayer["est"]["facing_outlines_mm"] {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out: NonNullable<PlanInputLayer["est"]["facing_outlines_mm"]> = [];
  for (const o of v) {
    if (!Array.isArray(o)) return undefined;
    const outline: (typeof out)[number] = [];
    for (const seg of o) {
      if (!Array.isArray(seg)) return undefined;
      outline.push([...seg] as (typeof outline)[number]);
    }
    out.push(outline);
  }
  return out;
}

/** A charged round-join/kink term theta + 2*tan(theta/2):
 * plausible only for a convex turn inside (0, pi) whose term
 * stays under the same 1000 cap (theta within ~0.23 degrees
 * of pi is the hairpin sliver). */
function plausibleJoinTerm(theta: number): boolean {
  return (
    Number.isFinite(theta) &&
    theta > 0 &&
    theta < Math.PI &&
    theta + 2 * Math.tan(theta / 2) <= 1000
  );
}

/** A contour_arcs entry: sweep within one revolution (a lone
 * circle reads 2*pi, a pinch arc up to 2*pi) and a usable
 * radius. The swing dMax is not guarded — NaN there simply
 * never charges the swing. The mixed-sign aggregate stands
 * (v426mixedsignarcagg decision, arcaggconsistency §4.1):
 * net sweep ~0 with sum |theta| large prices the aggregated
 * vanish corrections (50/50 quarter arcs r0.001 on L40 fields
 * at perim 10000: estProfile 1000.176 vs no-arcs 1006.991,
 * facing 16.058 vs 18.329) because a legit outline carries
 * exactly that descriptor — a 25-tooth comb with r0.001
 * fillets at every tooth corner reads sharp 8 / round 14.283
 * / joins 4 / 50+50 quarter arcs and its flown outer contour
 * is the priced formula contour to 0.001 mm (9911.792). No
 * descriptor-only check (vanish-aggregate cap, sum |theta|
 * cap, stub-demand vs perimeter) separates an invented
 * aggregate from that comb or the tangent wave, so this is
 * plausible-but-large, like sharp -500; pinned in
 * contour_guard.test.ts. Single-sign aggregates are the
 * net-sweep consistency guard's surface, not this one's. */
function plausibleArc(theta: number, r: number): boolean {
  return (
    Number.isFinite(theta) &&
    Math.abs(theta) <= 2 * Math.PI &&
    Number.isFinite(r) &&
    r >= 0
  );
}

/** Arc aggregate consistency (v426arcaggconsistency,
 * kinkwindowguard §4.3): per-entry plausibility cannot see a
 * net sweep the junction evidence cannot pay for. Total
 * turning is 2*pi per loop — arc sweep plus junction turns —
 * so a large net sweep reads legit only beside large junction
 * sums: a 50-tooth filleted comb carries 100 x [-1.571, 5]
 * (net -157.1) with sharp 208 / round 371.363, and a 50-bump
 * comb net +157.1 with sharp -192, while the same arcs on
 * L40 fields (sharp 8 / round 17.854) under-price the outer
 * contour (957.111 vs Steiner 1007.128 at perim 10000) and
 * explode/clamp the facing contour. The bound is the turning
 * total plus the junction evidence the record itself carries,
 * |sharp| + round, with 3 dp rounding slack per arc (a
 * rounded rect reads net 6.284 at sharp/round 0). Net sweep
 * only, never sum |theta|: alternating bumps/bites cancel
 * legitimately (tangent wave sum |theta| 65.973, net +3.142,
 * sharp 4 / round 7.142). Like the 1000 caps this is a
 * plausibility bound, not an identity — a contrived record
 * whose junction terms cancel inside sharp/round while the
 * sweep adds prices the absent-field fallback, bounded.
 * `roundEvidence` is the round sum the consumer actually
 * charges from: outerContourPerim's scalar (already capped),
 * estFacing's joins-derived sum under joins (a hostile scalar
 * there is not charged and must not acquit the aggregate) or
 * its scalar otherwise. */
function plausibleArcAggregate(
  arcSweep: number,
  arcCount: number,
  sharp: number,
  roundEvidence: number,
  loops = 1,
): boolean {
  return (
    Number.isFinite(arcSweep) &&
    Math.abs(arcSweep) <=
      2 * Math.PI * Math.max(1, loops) +
        Math.abs(sharp) +
        roundEvidence +
        0.001 * (arcCount + 2)
  );
}

/** A contour tuple list (contour_arcs / contour_round_joins /
 * contour_kink_joins[_out] / contour_outer[_v]_notches): absent
 * or an array of tuple arrays. A present non-array or null-entry
 * list threw in the destructure loops (v426nestedscalarcensus);
 * implausible prices the degenerate/Steiner contour fallback,
 * like a degenerate charged term. Entry contents keep their
 * existing per-term guards. */
function plausibleTupleList(v: unknown): boolean {
  return v === undefined || (Array.isArray(v) && v.every((t) => Array.isArray(t)));
}

/** Plausible-but-large shrink (shrinkguard §4.2,
 * v426shrinklarge): the linear offset model perim - shrink*d
 * is exact only until the first offset trim. An acute spike
 * on a broad pocket (tip 1.91deg: shrink 124.066, perim
 * 259.008) makes the linear ring-0 length negative at
 * toolR 3.175 while the trimmed-spike ring exists (true ring
 * 174.60 mm, collapse 14.862) — pricing the linear factor
 * zeroes the pocket (estPocket no-ring guard) or clamps its
 * rings to 0 (filled/island/tail). Where the linear ring-0
 * length is non-positive AND the caller proves a ring forms
 * at d (collapse/inradius/min-width evidence in estPocket,
 * collapse per ring in the tail, circle radius in the island
 * branch), price the Steiner factor 2*pi per loop — the
 * fallback estFinish/estProfile already take at the same
 * crossing. Without proof the linear factor stands: an
 * uncuttable thin triangle (shrink 204, collapse 0.99) keeps
 * its no-ring zero, and a legit large shrink whose ring-0
 * length is positive (triangle shrink 44.205, linear-exact)
 * is untouched. The intermediate regime (linear ring-0
 * positive but already trimmed) still mis-prices — the
 * filed bound, battery_v426shrinklarge §4. Finish/profile
 * census (v426finishprofiletrim, battery §0, 22 shapes x
 * EM1.6-12.7, true contour from offsetLoopAll): spike
 * w=1 EM6.35 finish 4.559 vs true-contour form 12.565
 * (contour linear 54.42 <= true 174.63 <= Steiner 238.08,
 * gap <= (shrink - 2*pi)*d), while a thin tab EM12.7
 * over-prices (finish 13.537 vs 10.971, tab trimmed off)
 * — both signs, so no shrink-side form fixes it. The
 * gated-Steiner candidate (shrink > 1.02*perim/collapse)
 * breaks small-d exactness (w=1 EM1.6 linear exact
 * 53.986, gated 65.553) and misses w=3 (ratio 0.949);
 * collapse is pinch-collapse, not the trim distance, so
 * no d gate exists in the est fields; the perim/collapse
 * cap stays rejected (trimcapcensus) and would pre-empt
 * the zero-crossing Steiner fallback above. Decision:
 * bound pinned (finish_profile_trim.test.ts), behavior
 * untouched; the d-aware fix is classifier-emitted
 * trim-event distance + post-trim shrink per loop
 * (piecewise-linear P(d)) across all shrink consumers —
 * a feature slice, filed battery_v426finishprofiletrim
 * §4. */
function trimmedShrinkFactor(
  shrink: number | null | undefined,
  perim: number,
  d: number,
  ringProven: boolean,
  loops = 1,
): number {
  const factor = shrinkFactor(shrink, loops);
  if (ringProven && perim - factor * d <= 1e-9) {
    return 2 * Math.PI * Math.max(1, loops);
  }
  return factor;
}

/** Trim-event piecewise contour (v426trimregimepiecewise,
 * the feature slice finishprofiletrim §4.1 filed): a loop
 * record may carry trim_events — classifier-measured knots
 * [d_mm, contour_mm, post_trim_shrink] of P(d), the flown
 * inward contour length (loopTrimEvents). Pricing is the
 * linear shrink form until the first event, then
 * contour_i - slope_i*(d - d_i) per segment: the jump at a
 * trim (tab drop, spike stub rise) rides the contour datum,
 * the decaying post-trim slope rides the knot list. Census:
 * within 0.05 mm of offsetLoopAll at standard radii where
 * linear errs 38-678 mm. A record is plausible iff 1..32
 * triples, d strictly increasing in (0, 25], contour in
 * [0, perim], rising at most 2.5 mm at an event (the spike
 * arc-stub jump reads +1.74 max in census; tab/dumbbell
 * drops are the other sign), slope finite
 * with |slope| <= 10000, and each segment lands on the next
 * event's contour within 0.1 mm + |slope|*0.001 (3 dp d
 * rounding; the jump segment's huge
 * slope is thereby bounded by its tiny width — a hostile
 * wide huge-slope segment cannot invent contour). Anything
 * else (absent, stored/hand-written bogus) is no signal:
 * consumers price linear/Steiner exactly as before. */
type TrimEvents = [number, number, number][];

function plausibleTrimEvents(
  events: TrimEvents | null | undefined,
  perim: number,
): events is TrimEvents {
  if (!Array.isArray(events) || events.length === 0 || events.length > 32) return false;
  if (!(perim > 0) || !Number.isFinite(perim)) return false;
  let prevD = 0;
  let prevContour = perim;
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (!Array.isArray(e) || e.length !== 3) return false;
    const [d, contour, slope] = e;
    if (
      typeof d !== "number" || !Number.isFinite(d) || d <= prevD || d > 25 ||
      typeof contour !== "number" || !Number.isFinite(contour) ||
      contour < 0 || contour > perim || contour > prevContour + 2.5 ||
      typeof slope !== "number" || !Number.isFinite(slope) || Math.abs(slope) > 10000
    ) {
      return false;
    }
    const next = events[i + 1];
    if (next !== undefined && Array.isArray(next) && next.length === 3) {
      const landed = contour - slope * (next[0]! - d);
      if (!Number.isFinite(landed) || Math.abs(landed - next[1]!) > 0.1 + Math.abs(slope) * 0.001) return false;
    }
    prevD = d;
    prevContour = contour;
  }
  return true;
}

/** One loop's inward contour length at offset d: piecewise
 * when the record carries plausible trim_events, else the
 * linear shrinkFactor form. Callers that price the
 * zero-crossing Steiner fallback keep it for the no-events
 * case; with events the measured P(d) stands (clamped at
 * 0 past vanish). */
function trimContourLen(
  perim: number,
  shrink: number | null | undefined,
  d: number,
  events: TrimEvents | null | undefined,
): number {
  if (!plausibleTrimEvents(events, perim) || d <= events[0]![0]) {
    return perim - shrinkFactor(shrink) * d;
  }
  let cur = events[0]!;
  for (const e of events) {
    if (d > e[0]) cur = e;
    else break;
  }
  return Math.max(0, cur[1] - cur[2] * (d - cur[0]));
}

/** One loop's contour at offset d, trim knots vs tip arcs
 * (v426trimregimepiecewise x v426hairpintipouter stack
 * union): plausible trim_events are measured P(d) — the
 * arc-vanish regime is already in the knots, so the tip
 * add-back prices only on the no-knots linear baseline
 * (shrunkContourLen); both together would double-count. */
function loopContourLen(
  perim: number,
  shrink: number | null | undefined,
  d: number,
  events: TrimEvents | null | undefined,
  tips: [number, number][] | undefined,
): number {
  return plausibleTrimEvents(events, perim)
    ? trimContourLen(perim, shrink, d, events)
    : shrunkContourLen(perim, shrink, d, tips);
}

/** Aggregate contour over a layer's loops at offset d from
 * complete loop_rings records, when at least one loop
 * carries plausible trim_events; null otherwise (the caller
 * keeps its merged linear/Steiner form byte-identical).
 * Complete means one record per loop with perim/shrink sums
 * matching the merged est within 3 dp rounding — the
 * finish/profile helical guard, extended to one loop. A
 * loop without events contributes its linear contour
 * clamped at 0 (its own trim regime, if any, is unrecorded;
 * the merged Steiner crossing fallback it replaces was
 * already an over-price there). */
function aggregateTrimContour(
  layer: PlanInputLayer,
  contours: number,
  d: number,
): number | null {
  const e = layer.est;
  const rings = e.loop_rings;
  if (!Array.isArray(rings) || rings.length !== contours || contours < 1) return null;
  const tol = 0.0015 * contours + 0.001;
  const perimSum = rings.reduce((s, r) => s + (r?.perim_mm ?? NaN), 0);
  const shrinkSum = rings.reduce((s, r) => s + (r?.shrink ?? NaN), 0);
  if (
    !rings.every(
      (r) =>
        r !== null && typeof r === "object" &&
        r.perim_mm > 0 && Number.isFinite(r.perim_mm) && Number.isFinite(r.shrink),
    ) ||
    (e.perimeter_mm !== undefined &&
      !(Number.isFinite(e.perimeter_mm) && Math.abs(perimSum - e.perimeter_mm) <= tol)) ||
    (e.shrink !== undefined &&
      !(Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol))
  ) {
    return null;
  }
  if (!rings.some((r) => plausibleTrimEvents(r.trim_events, r.perim_mm))) return null;
  return rings.reduce(
    (s, r) => s + Math.max(0, loopContourLen(r.perim_mm, r.shrink, d, r.trim_events, r.tip_arcs)),
    0,
  );
}

/** Degenerate-descriptor guard (sharpcensus §4.3,
 * v426swingdmaxnan): perimeter_mm / area_mm2 / bbox_mm are
 * the primary geometry descriptors every estimator reads,
 * and on stored/hand-written ests a hostile value poisons
 * or explodes the price — perim/area NaN or Infinity reads
 * NaN/Infinity seconds in facing/pocket/profile/finish/
 * vcarve, negative facing perim inflates the raster inset,
 * negative profile perim prices negative seconds, and a
 * bbox height of Infinity OOM-kills facingLineYs (its grid
 * loop is unbounded in h/stepover). The swing dMax beside
 * them needs no guard: it is a pure gate (toolR <= dMax),
 * so NaN/negative never charges and +Inf charges exactly
 * the absent-field free-arc price (pinned in
 * descriptor_guard.test.ts). A descriptor is plausible iff
 * finite and inside generous physical caps — bbox sides at
 * most 10 m (a 4x8 sheet is 2.44 m; the largest stored
 * bench side is 133 mm), perim at most 1 km of contour
 * (bench max 705 mm), area at most 100 m2 and, when the
 * bbox is plausible, at most the bbox area (an outline's
 * area cannot exceed its bbox; merged areas sum over
 * disjoint outlines inside the union bbox). A present-but-
 * implausible field prices from the cross-field fallback —
 * perim as the bbox rectangle 2(w+h), area as the bbox
 * w*h, bbox as absent — never the exploded value and never
 * free; absent fields keep their absent semantics (the
 * classifier's own emission is always plausible, so no
 * legit price moves). */
/** The layer with implausible perimeter/area/bbox replaced
 * by their cross-field fallbacks (see above); the layer
 * itself when every present field is plausible. */
function guardedDescriptorLayer(layer: PlanInputLayer): PlanInputLayer {
  const e = layer.est;
  const bbox = plausibleBbox(e.bbox_mm) ? e.bbox_mm : null;
  const bboxBad = e.bbox_mm !== undefined && e.bbox_mm !== null && bbox === null;
  const rectPerim = bbox ? 2 * (bbox[2] - bbox[0] + (bbox[3] - bbox[1])) : 0;
  const bboxArea = bbox ? (bbox[2] - bbox[0]) * (bbox[3] - bbox[1]) : 0;
  const perim = e.perimeter_mm;
  const perimBad = perim !== undefined && !plausibleDescriptorPerim(perim);
  const area = e.area_mm2;
  const areaBad =
    area !== undefined &&
    !plausibleDescriptorArea(area, bbox === null ? undefined : bboxArea * (1 + 1e-6) + 0.01);
  if (!bboxBad && !perimBad && !areaBad) return layer;
  // Nested-record lists (v426nestedconsumerguard): a
  // non-array list or a null/non-object entry threw in the
  // consumers. Replace the list with poison entries ({})
  // preserving length and indices — every record guard
  // rejects {}, so counts/attribution mismatch fail-safe
  // exactly as a hostile record does, never absent (an
  // absent child_outers would price the island model
  // without its child instead of failing safe to the MRR).
  const nested: Record<string, unknown> = {};
  for (const key of ["notches", "islands", "child_outers", "loop_rings", "loops"] as const) {
    const v = e[key];
    if (v === undefined) continue;
    if (!Array.isArray(v)) nested[key] = [{}];
    else if (v.some((r) => !isRecord(r))) {
      nested[key] = v.map((r) => (isRecord(r) ? r : {}));
    }
  }
  if (!bboxBad && !perimBad && !areaBad && Object.keys(nested).length === 0) return layer;
  return {
    ...layer,
    est: {
      ...e,
      ...(bboxBad ? { bbox_mm: null } : {}),
      ...(perimBad ? { perimeter_mm: rectPerim } : {}),
      ...(areaBad ? { area_mm2: bboxArea } : {}),
      ...nested,
    },
  };
}

/** A child outer's wall-contour length at toolR
 * (v426hairpinsteiner, steinerchild §4.1): the linear shrink
 * contour, Steiner when degenerate — except a forming
 * hairpin child carrying the classifier's arc factor: once
 * toolR reaches hairpin_dmin_mm the generator's untrimmed
 * offsetLoop join at the hairpin tip becomes an arc excursion
 * up the spike and the contour is perimeter - factor*toolR
 * (spike-body 104.88 flown vs Steiner 87.852; an intermediate
 * spike whose linear contour is still positive flies 111.632
 * vs linear 38.793; a two-spike child's factor is negative,
 * its contour longer than its perimeter). Below the flip
 * radius the linear contour is exact and stands. An absent,
 * non-finite, or implausible factor/dMin (stored/hand
 * records) is no signal and prices as before — the factor
 * bound mirrors plausibleShrink's spirit: a legit arc factor
 * is a sum of junction contributions, each in [-pi, ~6], so
 * |factor| > 100 is hostile, not geometry. A concave
 * filleted notch child instead carries signed_shrink
 * (v426concavefilletednotch, hairpinfilletedtip §4.1): the
 * signed miter sum with concave tangent arcs at their sweep,
 * the factor the flown contour actually shrinks by —
 * loopShrink's absolute value priced the tri notch's contour
 * at Steiner 86.220 vs flown 78.250 (toolR 3.175) and
 * linear-abs 29.762 vs flown 92.210 (toolR 1.5875). The
 * classifier emits it only for that form and never alongside
 * a hairpin factor (a sharp junction excludes it), so the
 * hairpin branch keeps precedence and a signed field on a
 * hairpin record is no signal; an absent, non-finite, or
 * implausible signed_shrink (outside (0, 1000], the shrink
 * cap) prices as before. `perim` is the filled outline's
 * perimeter when this tool fills a child notch — the filled
 * slot's corners cancel in both factors, so the same factor
 * prices the filled contour (slot + tri notch: filled
 * 146.170 - 8.794*3.175 = 118.250 flown). A non-positive
 * contour prices nothing (the caller skips it). */
/** One kinked arc junction's correction to the kink_base
 * contour (v426kinkedjunctiondetour): the offset neighbour
 * line meets the offset arc at a shifted angle, so the line
 * trim and the arc span shift differ from the baseline's
 * tan(delta/2) line term. Local frame: arc entry/exit at
 * angle 0, s = sign(theta) (+1 convex, -1 concave), rho the
 * offset radius. The intersection extension a solves
 * a^2 - 2*s*r*sin(delta)*a - 2*s*r*d*(1-cos(delta)) = 0 (root
 * near 0); a negative discriminant is the detour regime (the
 * offset line misses the offset arc — the generator joins
 * around the vertex, sweep delta or 2pi+delta), as is a
 * candidate outside the offsetter's join tolerance
 * (2d + 5 beyond the segment ends). */
function kinkJunctionCorrection(
  s: number, r: number, delta: number, d: number, side: "in" | "out",
  len: number,
): { corr: number; ext: number } | null {
  if (Math.abs(delta) < 1e-12) return { corr: 0, ext: 0 };
  const rho = r - s * d;
  const disc = r * r * Math.sin(delta) ** 2 - 2 * s * r * d * (1 - Math.cos(delta));
  if (disc < 0) return null;
  const aIn =
    -s * r * Math.sin(delta) +
    s * Math.sign(Math.sin(delta)) * Math.sqrt(disc);
  let corr: number;
  let ext: number;
  let shift: number;
  if (side === "in") {
    const ux = s > 0 ? Math.sin(delta) : -Math.sin(delta);
    const uy = s > 0 ? Math.cos(delta) : -Math.cos(delta);
    const nx = s > 0 ? -Math.cos(delta) : Math.cos(delta);
    const ny = s > 0 ? Math.sin(delta) : -Math.sin(delta);
    shift = Math.atan2(d * ny + aIn * uy, r + d * nx + aIn * ux);
    corr = aIn + d * Math.tan(delta / 2) - s * rho * shift;
    ext = aIn;
  } else {
    const b = -aIn;
    const ux = s > 0 ? -Math.sin(delta) : Math.sin(delta);
    const uy = s > 0 ? Math.cos(delta) : -Math.cos(delta);
    const nx = s > 0 ? -Math.cos(delta) : Math.cos(delta);
    const ny = s > 0 ? -Math.sin(delta) : Math.sin(delta);
    shift = Math.atan2(d * ny + b * uy, r + d * nx + b * ux);
    corr = -b + d * Math.tan(delta / 2) + s * rho * shift;
    ext = b;
  }
  const joinTol = 2 * d + 5;
  if (ext > joinTol || ext < -len - joinTol || Math.abs(shift) * rho > joinTol) {
    return null;
  }
  return { corr, ext };
}

/** The kinked-junction child contour (v426kinkedjunctiondetour,
 * concavefilletednotch §4.2 + hairpinfilletedtip §4.2):
 * perimeter - kink_base*toolR plus each arc's regime
 * correction — intersect (offset line meets offset arc),
 * detour (join arc around the vertex when it misses), trim
 * (the neighbour offset lines cross on their segments and
 * drop the arc before it vanishes, the generator's trim-arcs
 * predicate mirrored locally), and vanish (toolR >= r: the
 * neighbour lines miter at their virtual corner, contour
 * slope 2*tan(run/2) with the constant extension
 * extIn + extOut - r*theta past r). Exact (err 0.0000) on
 * every kinked form flown in the census; tangent arcs in the
 * same outline ride the same formula (their corrections are
 * the vanish term), so a mixed outline needs no sibling
 * composition — this branch prices the whole contour when a
 * kinked junction is present, under hairpin precedence. A
 * hostile/absent record (non-finite, out-of-range, all-tangent,
 * a vanish miter outside the join tolerance) is no signal and
 * returns null: today's linear/Steiner pricing stands. */
function kinkedChildContourLength(
  child: ChildOuterRecord, toolR: number,
): number | null {
  const base = child.kink_base;
  const arcs = child.kink_arcs;
  if (
    typeof base !== "number" || !Number.isFinite(base) || Math.abs(base) > 1000 ||
    !Array.isArray(arcs) || arcs.length === 0 || arcs.length > 64
  ) {
    return null;
  }
  let kinked = false;
  let corr = 0;
  for (const arc of arcs) {
    if (!Array.isArray(arc) || arc.length !== 6) return null;
    const [theta, r, dIn, dOut, lenIn, lenOut] = arc;
    if (
      ![theta, r, dIn, dOut, lenIn, lenOut].every(
        (v) => typeof v === "number" && Number.isFinite(v),
      ) ||
      !(Math.abs(theta!) > 1e-9 && Math.abs(theta!) < 2 * Math.PI) ||
      !(r! > 0 && r! <= 1000) ||
      Math.abs(dIn!) > 2.214 || Math.abs(dOut!) > 2.214 ||
      !(lenIn! > 0 && lenIn! <= 1e6) || !(lenOut! > 0 && lenOut! <= 1e6)
    ) {
      return null;
    }
    if (Math.abs(dIn!) > 1e-4 || Math.abs(dOut!) > 1e-4) kinked = true;
    const s = Math.sign(theta!);
    const d = toolR;
    // Neighbour-line virtual corner (vanish/trim geometry, arc
    // entry at angle 0, exit at theta, centre at the origin).
    const ein = { x: r!, y: 0 };
    const eout = { x: r! * Math.cos(theta!), y: r! * Math.sin(theta!) };
    const ain = Math.PI / 2 - dIn!;
    const aout = theta! + Math.PI / 2 + dOut!;
    const uin = { x: Math.cos(ain), y: Math.sin(ain) };
    const uout = { x: Math.cos(aout), y: Math.sin(aout) };
    const det = uin.x * -uout.y - uin.y * -uout.x;
    if (Math.abs(det) < 1e-12) return null;
    const dx0 = eout.x - ein.x;
    const dy0 = eout.y - ein.y;
    const extIn = (dx0 * -uout.y - dy0 * -uout.x) / det;
    const extOut = -((uin.x * dy0 - uin.y * dx0) / det);
    const arcRun = theta! + dIn! + dOut!;
    const vanishCorr =
      -(-Math.tan(dIn! / 2) - Math.tan(dOut! / 2) +
        2 * Math.tan(arcRun / 2) - theta!) * d +
      (extIn + extOut - r! * theta!);
    if (s > 0) {
      if (Math.abs(2 * Math.tan(arcRun / 2)) > 1000) return null;
      // Trim/vanish miter point of the neighbour offset lines.
      const nin = { x: -uin.y, y: uin.x };
      const nout = { x: -uout.y, y: uout.x };
      const ax = ein.x + d * nin.x;
      const ay = ein.y + d * nin.y;
      const bx = eout.x + d * nout.x;
      const by = eout.y + d * nout.y;
      const t = ((bx - ax) * -uout.y - (by - ay) * -uout.x) / det;
      const u = (uin.x * (by - ay) - uin.y * (bx - ax)) / det;
      if (d >= r!) {
        // Vanish: the miter must sit within the join tolerance
        // of both neighbour segments, else the generator detours
        // around the entry vertex (unmodelled — price as today).
        const joinTol = 2 * d + 5;
        if (t > joinTol || t < -lenIn! - joinTol ||
            u < -joinTol || u > lenOut! + joinTol) {
          return null;
        }
        corr += vanishCorr;
        continue;
      }
      const ji = kinkJunctionCorrection(s, r!, dIn!, d, "in", lenIn!);
      const jo = kinkJunctionCorrection(s, r!, dOut!, d, "out", lenOut!);
      if (ji !== null && jo !== null) {
        const px = ax + t * uin.x;
        const py = ay + t * uin.y;
        const rel = ((Math.atan2(py, px) % (2 * Math.PI)) + 2 * Math.PI) %
          (2 * Math.PI);
        const distArc = rel <= theta!
          ? Math.abs(Math.hypot(px, py) - r!)
          : Math.min(
              Math.hypot(px - ein.x, py - ein.y),
              Math.hypot(px - eout.x, py - eout.y),
            );
        if (
          t <= ji.ext + 0.01 && t >= -lenIn! - 0.01 &&
          u >= jo.ext - 0.01 && u <= lenOut! + 0.01 &&
          distArc >= d - 0.05
        ) {
          corr += vanishCorr;
          continue;
        }
        corr += ji.corr + jo.corr;
        continue;
      }
      const detour = (delta: number): number =>
        d * Math.tan(delta / 2) + d * (delta > 0 ? delta : 2 * Math.PI + delta);
      corr += (ji?.corr ?? detour(dIn!)) + (jo?.corr ?? detour(dOut!));
      continue;
    }
    const ji = kinkJunctionCorrection(s, r!, dIn!, d, "in", lenIn!);
    const jo = kinkJunctionCorrection(s, r!, dOut!, d, "out", lenOut!);
    const detour = (delta: number): number =>
      d * Math.tan(delta / 2) + d * (delta > 0 ? delta : 2 * Math.PI + delta);
    corr += (ji?.corr ?? detour(dIn!)) + (jo?.corr ?? detour(dOut!));
  }
  if (!kinked || !Number.isFinite(corr)) return null;
  const contour = child.perimeter_mm - base * toolR + corr;
  return Number.isFinite(contour) ? contour : null;
}

function childContourLength(
  child: ChildOuterRecord,
  toolR: number,
  perim: number = child.perimeter_mm,
): number {
  const factor = child.hairpin_factor;
  const dMin = child.hairpin_dmin_mm;
  const hairpinValid =
    typeof factor === "number" && Number.isFinite(factor) && Math.abs(factor) <= 100 &&
    typeof dMin === "number" && Number.isFinite(dMin) && dMin >= 0 && dMin <= 25;
  if (hairpinValid && toolR >= dMin) {
    return perim - factor * toolR;
  }
  // Kinked-junction regime (v426kinkedjunctiondetour)
  // after hairpin precedence, before trim/signed/tip
  // baselines: a kinked arc's detour is its own form and
  // must not also collect trim-knot or tip add-backs.
  const kinked = kinkedChildContourLength(child, toolR);
  if (kinked !== null) return kinked;
  // Trim-event piecewise contour (v426trimregimepiecewise)
  // when the child carries measured knots and no hairpin
  // excursion prices above: the trimmed contour the
  // generator flies, both signs. The Steiner crossing
  // fallback below stands only without plausible events.
  if (plausibleTrimEvents(child.trim_events, child.perimeter_mm)) {
    return trimContourLen(child.perimeter_mm, child.shrink, toolR, child.trim_events);
  }
  const signed = child.signed_shrink;
  const signedValid =
    !hairpinValid &&
    typeof signed === "number" && Number.isFinite(signed) &&
    signed > 0 && signed <= DEGENERATE_SHRINK_CAP;
  const shrink = signedValid ? signed : shrinkFactor(child.shrink);
  let contour = perim - shrink * toolR;
  // Filleted-tip arc-vanish add-back (v426hairpinfilletedtip):
  // a convex tangent arc's miter term in the baseline shrink
  // is 2*tan(theta/2), but the flown contour shrinks the arc
  // by its sweep theta while it survives and miters at the
  // virtual sharp corner once it vanishes, so the linear
  // form under-prices by (2*tan(theta/2) - theta) *
  // min(toolR, r) per arc (tri spike hw2 rf0.5 contour
  // 77.496 flown vs linear 68.970 at toolR 1.5875; rounded
  // rect r2 x4 54.600 vs 51.166). The baseline it corrects
  // is the plausible record shrink, or a valid signed_shrink
  // when a concave filleted notch carries the baseline
  // (notch+spike signed-only 93.877 vs flown 102.406). An
  // absent, malformed, or implausible tip_arcs (sweep
  // outside (-pi, pi) or zero, non-positive/absurd radius,
  // total correction past the perimeter in magnitude — a
  // valid fillet's correction is bounded by its tangent
  // lengths, inside the perimeter) is no signal and prices
  // as before. No shrink-consistency cross-check on the
  // list (v426tiparcshrink decision, hostiletiparcbound
  // §4.1): the arc miter sum vs the record shrink does not
  // separate hostile lists from legit emission — a 10-tooth
  // comb with filleted tips emits 20x[pi/2, 2] at shrink 8
  // (miter sum 40), tunable by bottom spikes/base height to
  // shrink 12.877 at perimeter 105.883, the hostile hw5
  // record's exact (tip_arcs, shrink, perimeter); a 16-tooth
  // comb with filleted reflex bases emits 30x[-pi/2, 2]
  // likewise across that shrink, signed_shrink null when a
  // kinked arc elsewhere suppresses it. Only collapse_mm /
  // bbox (comb gap ~0 vs hw5 collapse 6.404) and, on the
  // concave side, tangent-width vs perimeter separate them —
  // a joint consistency bound is the residual fix form, not
  // a miter-sum-vs-shrink refusal, which would refuse the
  // legit combs.
  if ((signedValid || plausibleShrink(child.shrink)) && Array.isArray(child.tip_arcs)) {
    let delta = 0;
    let valid = child.tip_arcs.length <= 64;
    for (const entry of child.tip_arcs) {
      const theta = Array.isArray(entry) ? entry[0] : undefined;
      const r = Array.isArray(entry) ? entry[1] : undefined;
      if (
        typeof theta !== "number" || !Number.isFinite(theta) ||
        theta === 0 || !(theta > -Math.PI) || !(theta < Math.PI) ||
        typeof r !== "number" || !Number.isFinite(r) || !(r > 0) || r > 1000
      ) {
        valid = false;
        break;
      }
      // A concave tangent arc (theta < 0, a filleted inner
      // corner) is the mirror term: the flown contour shrinks
      // it by its sweep at every toolR (the arc grows, never
      // vanishes), so the signed-miter linear form over-prices
      // by (2*tan(|theta|/2) - |theta|) * toolR, uncapped —
      // the same signed term priced at toolR instead of
      // min(toolR, r) (rounded L child, 5 convex r2 + concave
      // fillet r2: contour 148.566 at toolR 1 and 132.379 at
      // 3.175, flown exact). But a valid signed_shrink baseline
      // already prices concave arcs at their sweep, so concave
      // entries are skipped there — applying them again would
      // double-count the notch.
      if (theta < 0 && signedValid) continue;
      delta +=
        (2 * Math.tan(theta / 2) - theta) * (theta > 0 ? Math.min(toolR, r) : toolR);
    }
    if (valid && Number.isFinite(delta) && Math.abs(delta) <= perim) {
      contour += delta;
    }
  }
  if (!(contour > 0) || !Number.isFinite(contour)) {
    contour = perim - 2 * Math.PI * toolR;
  }
  return contour;
}

/** One kinked arc junction's correction to the filled-kink
 * contour baseline (v426filledkinkedarc): the offset
 * neighbour line meets the offset arc at a shifted angle, so
 * the line trim and arc span shift differ from the baseline's
 * tan(delta/2) line term. Local frame: arc entry/exit at
 * angle 0, s = sign(theta), rho the offset radius. The
 * intersection extension solves a^2 - 2*s*r*sin(delta)*a -
 * 2*s*r*d*(1-cos(delta)) = 0 (root near 0); a negative
 * discriminant is the detour regime (the offset line misses
 * the offset arc — the generator joins around the vertex,
 * sweep delta or 2pi+delta), as is a candidate outside the
 * offsetter's join tolerance (2d + 5 beyond the segment
 * ends). */
function filledKinkJunctionCorrection(
  s: number, r: number, delta: number, d: number, side: "in" | "out",
  len: number,
): { corr: number; ext: number } | null {
  if (Math.abs(delta) < 1e-12) return { corr: 0, ext: 0 };
  const rho = r - s * d;
  const disc = r * r * Math.sin(delta) ** 2 - 2 * s * r * d * (1 - Math.cos(delta));
  if (disc < 0) return null;
  const aIn =
    -s * r * Math.sin(delta) +
    s * Math.sign(Math.sin(delta)) * Math.sqrt(disc);
  let corr: number;
  let ext: number;
  let shift: number;
  if (side === "in") {
    const ux = s > 0 ? Math.sin(delta) : -Math.sin(delta);
    const uy = s > 0 ? Math.cos(delta) : -Math.cos(delta);
    const nx = s > 0 ? -Math.cos(delta) : Math.cos(delta);
    const ny = s > 0 ? Math.sin(delta) : -Math.sin(delta);
    shift = Math.atan2(d * ny + aIn * uy, r + d * nx + aIn * ux);
    corr = aIn + d * Math.tan(delta / 2) - s * rho * shift;
    ext = aIn;
  } else {
    const b = -aIn;
    const ux = s > 0 ? -Math.sin(delta) : Math.sin(delta);
    const uy = s > 0 ? Math.cos(delta) : -Math.cos(delta);
    const nx = s > 0 ? -Math.cos(delta) : Math.cos(delta);
    const ny = s > 0 ? -Math.sin(delta) : Math.sin(delta);
    shift = Math.atan2(d * ny + b * uy, r + d * nx + b * ux);
    corr = -b + d * Math.tan(delta / 2) + s * rho * shift;
    ext = b;
  }
  const joinTol = 2 * d + 5;
  if (ext > joinTol || ext < -len - joinTol || Math.abs(shift) * rho > joinTol) {
    return null;
  }
  return { corr, ext };
}

/** The kinked filled-arc contour delta over the linear
 * P_filled - shrink*d at offset d (v426filledkinkedarc,
 * filledtipaddback §4.2): -base_delta*d plus each arc's
 * regime correction — intersect, detour (join arc around
 * the kink vertex), trim (neighbour offset lines cross on
 * their segments and drop the arc, the generator's
 * trim-arcs predicate mirrored locally), vanish-miter
 * (d >= r, neighbour lines meet within join tolerance),
 * and vanish-detour (d >= r, parallel or out-of-tolerance
 * neighbour lines — the generator joins around the arc
 * entry vertex, sweep read off the offset line ends).
 * Exact (err 0.0000 vs offsetLoop) on every census form;
 * tangent/concave arcs ride the same formula, so a mixed
 * outline needs no sibling composition and no delta is
 * added twice. Null — today's linear price stands — for an
 * absent/hostile record (non-finite, out-of-range,
 * all-tangent, |delta| past the filled perimeter), at or
 * past the filled collapse dmax, or a non-positive offset. */
function filledKinkDelta(
  rec: {
    filled_kink_base_delta?: number;
    filled_kink_arcs?: [number, number, number, number, number, number][];
    filled_kink_dmax_mm?: number;
  },
  d: number,
  filledPerim: number,
): number | null {
  const baseDelta = rec.filled_kink_base_delta;
  const arcs = rec.filled_kink_arcs;
  const dmax = rec.filled_kink_dmax_mm;
  if (
    typeof baseDelta !== "number" || !Number.isFinite(baseDelta) ||
    Math.abs(baseDelta) > 1000 ||
    typeof dmax !== "number" || !Number.isFinite(dmax) || dmax <= 0 ||
    !(d > 0) || d >= dmax ||
    !Array.isArray(arcs) || arcs.length === 0 || arcs.length > 64 ||
    !(filledPerim > 0) || !Number.isFinite(filledPerim)
  ) {
    return null;
  }
  let kinked = false;
  let corr = 0;
  for (const arc of arcs) {
    if (!Array.isArray(arc) || arc.length !== 6) return null;
    const [theta, r, dIn, dOut, lenIn, lenOut] = arc;
    if (
      ![theta, r, dIn, dOut, lenIn, lenOut].every(
        (v) => typeof v === "number" && Number.isFinite(v),
      ) ||
      !(Math.abs(theta!) > 1e-9 && Math.abs(theta!) < 2 * Math.PI) ||
      !(r! > 0 && r! <= 1000) ||
      Math.abs(dIn!) > 2.214 || Math.abs(dOut!) > 2.214 ||
      !(lenIn! > 0 && lenIn! <= 1e6) || !(lenOut! > 0 && lenOut! <= 1e6)
    ) {
      return null;
    }
    if (Math.abs(dIn!) > 1e-4 || Math.abs(dOut!) > 1e-4) kinked = true;
    const s = Math.sign(theta!);
    const ein = { x: r!, y: 0 };
    const eout = { x: r! * Math.cos(theta!), y: r! * Math.sin(theta!) };
    const ain = Math.PI / 2 - dIn!;
    const aout = theta! + Math.PI / 2 + dOut!;
    const uin = { x: Math.cos(ain), y: Math.sin(ain) };
    const uout = { x: Math.cos(aout), y: Math.sin(aout) };
    const det = uin.x * -uout.y - uin.y * -uout.x;
    const arcRun = theta! + dIn! + dOut!;
    const detour = (delta: number): number =>
      d * Math.tan(delta / 2) + d * (delta > 0 ? delta : 2 * Math.PI + delta);
    if (s > 0) {
      if (Math.abs(2 * Math.tan(arcRun / 2)) > 1000) return null;
      const nin = { x: -uin.y, y: uin.x };
      const nout = { x: -uout.y, y: uout.x };
      const ax = ein.x + d * nin.x;
      const ay = ein.y + d * nin.y;
      const bx = eout.x + d * nout.x;
      const by = eout.y + d * nout.y;
      // Vanish-detour: join arc radius d around the entry
      // vertex, from the prev offset line's end to the next
      // offset line's start direction, CCW sweep; the
      // correction is that arc less the baseline arc region
      // (r*theta - d*theta - d*tan(dIn/2) - d*tan(dOut/2)).
      const vanishDetour = (): number => {
        const a0 = Math.atan2(ay - ein.y, ax - ein.x);
        const a1 = Math.atan2(by - ein.y, bx - ein.x);
        let sweep = (a1 - a0) % (2 * Math.PI);
        if (sweep < 0) sweep += 2 * Math.PI;
        return (
          d * sweep - r! * theta! + d * theta! +
          d * Math.tan(dIn! / 2) + d * Math.tan(dOut! / 2)
        );
      };
      if (Math.abs(det) < 1e-12) {
        if (d >= r!) {
          corr += vanishDetour();
          continue;
        }
        const ji = filledKinkJunctionCorrection(s, r!, dIn!, d, "in", lenIn!);
        const jo = filledKinkJunctionCorrection(s, r!, dOut!, d, "out", lenOut!);
        corr += (ji?.corr ?? detour(dIn!)) + (jo?.corr ?? detour(dOut!));
        continue;
      }
      const dx0 = eout.x - ein.x;
      const dy0 = eout.y - ein.y;
      const extIn = (dx0 * -uout.y - dy0 * -uout.x) / det;
      const extOut = -((uin.x * dy0 - uin.y * dx0) / det);
      const vanishCorr =
        -(-Math.tan(dIn! / 2) - Math.tan(dOut! / 2) +
          2 * Math.tan(arcRun / 2) - theta!) * d +
        (extIn + extOut - r! * theta!);
      const t = ((bx - ax) * -uout.y - (by - ay) * -uout.x) / det;
      const u = (uin.x * (by - ay) - uin.y * (bx - ax)) / det;
      if (d >= r!) {
        const joinTol = 2 * d + 5;
        if (
          t > joinTol || t < -lenIn! - joinTol ||
          u < -joinTol || u > lenOut! + joinTol
        ) {
          corr += vanishDetour();
        } else {
          corr += vanishCorr;
        }
        continue;
      }
      const ji = filledKinkJunctionCorrection(s, r!, dIn!, d, "in", lenIn!);
      const jo = filledKinkJunctionCorrection(s, r!, dOut!, d, "out", lenOut!);
      if (ji !== null && jo !== null) {
        const px = ax + t * uin.x;
        const py = ay + t * uin.y;
        const rel = ((Math.atan2(py, px) % (2 * Math.PI)) + 2 * Math.PI) %
          (2 * Math.PI);
        const distArc = rel <= theta!
          ? Math.abs(Math.hypot(px, py) - r!)
          : Math.min(
              Math.hypot(px - ein.x, py - ein.y),
              Math.hypot(px - eout.x, py - eout.y),
            );
        if (
          t <= ji.ext + 0.01 && t >= -lenIn! - 0.01 &&
          u >= jo.ext - 0.01 && u <= lenOut! + 0.01 &&
          distArc >= d - 0.05
        ) {
          corr += vanishCorr;
          continue;
        }
        corr += ji.corr + jo.corr;
        continue;
      }
      corr += (ji?.corr ?? detour(dIn!)) + (jo?.corr ?? detour(dOut!));
      continue;
    }
    const ji = filledKinkJunctionCorrection(s, r!, dIn!, d, "in", lenIn!);
    const jo = filledKinkJunctionCorrection(s, r!, dOut!, d, "out", lenOut!);
    corr += (ji?.corr ?? detour(dIn!)) + (jo?.corr ?? detour(dOut!));
  }
  if (!kinked || !Number.isFinite(corr)) return null;
  const delta = -baseDelta * d + corr;
  return Number.isFinite(delta) && Math.abs(delta) <= filledPerim ? delta : null;
}

/** Hole centres in the generator's order (sorted by x,
 * then y). */
function sortedCentres(layer: PlanInputLayer): [number, number][] {
  return [...(layer.centres ?? [])].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Peck drill, as generated: the tool pecks by its own
 * diameter from the stock top (full depth = start_depth +
 * cut_depth, not the cut depth alone), and every peck
 * re-plunges from clearance — the feed covers the air gap
 * plus the depth reached by that peck — then retracts to
 * clearance. Inter-hole traverses at clearance, in the
 * generator's centre order. When the drill opens on a
 * pocket floor that is in the plan (depends_on names a
 * pocket layer), the pecks start at the pocket floor
 * instead: each peck rapids down the cleared column to
 * one approach above the floor, feeds the peck depth,
 * and retracts — the air above the floor is never pecked
 * at feed rate. */
function estDrill(layer: PlanInputLayer, tool: PlanTool, st: ToolplanSettings): number {
  const e = layer.est;
  const centres = sortedCentres(layer);
  const n = centres.length > 0 ? centres.length : Math.trunc(e.hole_count ?? 1);
  const startDepth = layer.start_depth ?? 0.0;
  const cutDepth = depthMm(layer);
  const fullDepth = startDepth + cutDepth;
  const peck = Math.max(tool.dia_mm, 0.1);
  const gap = clearanceGapMm(layer, st);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const dep = layer.depends_on;
  const rapidDown =
    dep !== undefined &&
    dep !== null &&
    st._layer_names !== undefined &&
    st._layer_names.has(dep) &&
    st._layer_op !== undefined &&
    st._layer_op[dep] === "pocket";
  let feedS = 0.0;
  let rapidS = 0.0;
  if (rapidDown) {
    const nPecks = Math.max(1, ceilEps(cutDepth / peck));
    for (let k = 1; k <= nPecks; k++) {
      const depthK = k === nPecks ? cutDepth : k * peck;
      feedS += (BORE_RAPID_APPROACH_MM + depthK) / plunge;
      rapidS += (gap + startDepth - BORE_RAPID_APPROACH_MM) / RAPID_MM_S;
      rapidS += (gap + startDepth + depthK) / RAPID_MM_S;
    }
  } else {
    const nPecks = Math.max(1, ceilEps(fullDepth / peck));
    for (let k = 1; k <= nPecks; k++) {
      const depthK = k === nPecks ? fullDepth : k * peck;
      feedS += (gap + depthK) / plunge;
      rapidS += (gap + depthK) / RAPID_MM_S;
    }
  }
  let total = n * (feedS + rapidS);
  for (let i = 0; i + 1 < centres.length; i++) {
    const a = centres[i]!;
    const b = centres[i + 1]!;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]) / RAPID_MM_S;
  }
  return total;
}

/** Helical bore, as generated. When the bore opens on a
 * pocket floor that is in the plan, the generator rapids
 * down the cleared column to one approach above the floor
 * and helices only the CUT depth — the old full-depth
 * helix through the pocket void at feed rate is kept only
 * when the bore has no pocket dependency. Pitch =
 * stepdown per revolution, then one full circle at the
 * bottom; when the orbit radius exceeds the tool radius
 * the central pillar is cleared by further helices at
 * tiled radii (each over the same depth as the main
 * helix). Plus one entry per helix and the rapids between
 * holes (generator centre order). Known limit: the
 * planner cannot see the generator's geometric gate, so
 * if the bore's opening disc is not inside the
 * depended-on pocket's cut region the generator falls
 * back to the full-depth helix and runs slower than
 * estimated (safe direction, bounded by the void depth). */
export function estBore(layer: PlanInputLayer, toolIn: PlanTool, st: ToolplanSettings): number {
  const tool = guardedEstTool(toolIn);
  if (tool === null) return 0;
  const e = layer.est;
  const centres = sortedCentres(layer);
  const n = centres.length > 0 ? centres.length : Math.trunc(e.hole_count ?? 1);
  const dia = e.hole_dia_mm ?? layer.diameter ?? 0;
  const startDepth = layer.start_depth ?? 0.0;
  const cutDepth = depthMm(layer);
  const fullDepth = startDepth + cutDepth;
  const stepdown = Math.max(tool.stepdown_mm, 0.1);
  const dep = layer.depends_on;
  const rapidDown =
    dep !== undefined &&
    dep !== null &&
    st._layer_names !== undefined &&
    st._layer_names.has(dep) &&
    st._layer_op !== undefined &&
    st._layer_op[dep] === "pocket";
  const helixDepth = rapidDown ? cutDepth : fullDepth;
  const revs = Math.max(1, ceilEps(helixDepth / stepdown));
  const rh = (dia - tool.dia_mm) / 2.0;
  if (!(rh > 0.05)) {
    // No room for a helix: the planner never assigns such a
    // tool (v426borefallback: both bore gates require the
    // generator's exact rh > 0.05 predicate on top of tool
    // dia <= 0.8 * hole dia — the ratio alone admits rh <=
    // 0.05 for a custom endmill dia <= 0.4, and the generator
    // fails bore_too_small there), but stay total rather than
    // crash for direct callers. The horizontal price is a
    // decision pin (bore_rh_gate.test.ts): never assigned, so
    // it cannot rank a plan; pricing it at true 3D would
    // price a cut that never flies.
    const p = passes(depthMm(layer), stepdown);
    const perHole =
      (Math.PI * dia * p) / Math.max(tool.feed_mm_s, 0.1) +
      (depthMm(layer)) / Math.max(tool.plunge_mm_s, 0.1) +
      0.5;
    return n * perHole;
  }
  const toolR = tool.dia_mm / 2.0;
  const radii: number[] = [rh];
  if (rh > toolR) {
    const pillarR = rh - toolR;
    const step = tool.dia_mm * 0.8;
    // Work bound (v426esthostiletools): a tiny-dia tool
    // tiles the pillar at step dia*0.8, so the radii count
    // is unbounded as dia -> 0 (dia 0 hung outright before
    // the entry guard; dia 0.0001 priced ~125k helices).
    // Cap the count like the pocket ring cap; legit bore
    // tools (dia >= 0.3 custom, hole dia sheet-bounded)
    // never reach it. The generator flies the same
    // unbounded tiling — filed, not priced here.
    const kMax = Math.min(
      9999,
      Math.max(0, ceilEps((pillarR - 2 * toolR) / step)),
    );
    for (let k = 0; k <= kMax; k++) radii.push(toolR + k * step);
  }
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const gap = clearanceGapMm(layer, st);
  // Helix arcs at true 3D length (v426ramphoriz): the generator
  // drops dzPerArc = helixDepth/(revs*2) per semicircle, so each
  // semicircle flies hypot(pi*r, dzPerArc); the bottom circle is
  // flat. The old (revs+1) horizontal circles under-priced every
  // revolution by the hypot delta.
  const dzPerArc = helixDepth / (revs * 2);
  const arcS = radii.reduce(
    (s, r) => s + (2 * revs * Math.hypot(Math.PI * r, dzPerArc) + 2 * Math.PI * r) / feed,
    0,
  );
  // one entry per helix: rapid down the cleared column to one
  // approach above the floor + a 1 mm plunge feed (rapid-down),
  // or an air feed-down at plunge from clearance (full-depth)
  const entryS = rapidDown
    ? radii.length * ((gap + startDepth - BORE_RAPID_APPROACH_MM) / RAPID_MM_S + BORE_RAPID_APPROACH_MM / plunge)
    : radii.length * (gap / plunge);
  // traverses between successive helix radii inside one hole
  let traverseS = 0;
  for (let i = 0; i + 1 < radii.length; i++) {
    traverseS += Math.hypot(Math.abs(radii[i + 1]! - radii[i]!), gap + fullDepth) / RAPID_MM_S;
  }
  const retractS = (gap + fullDepth) / RAPID_MM_S;
  let total = n * (arcS + entryS + traverseS + retractS);
  for (let i = 0; i + 1 < centres.length; i++) {
    const a = centres[i]!;
    const b = centres[i + 1]!;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]) / RAPID_MM_S;
  }
  return Math.max(0, total);
}

interface FilledRing {
  runs: number;
  clipped: number;
  along_len: number;
  chord: number;
  type: "closed" | "straddle" | "near";
  a_lo: number;
  a_hi: number;
  cross_lo: number;
  cross_hi: number;
  first_start: [number, number];
  last_end: [number, number];
  clip?: number;
  clip_top?: number;
  clip_bot?: number;
  frag?: number;
  frags?: number[];
  // Per-fragment detail (band index, edge, gap centre) for
  // the zero-main decision below.
  frag_detail?: { frag: number; edge: number; gap_c: number; band: number }[];
  // Both edges near one band, no straddle: the side edges
  // are fully clipped and no main run exists
  // (v426filledzeromainentry) — runs excludes it, the
  // surviving length scales onto the fragments, and
  // first_start/last_end/horiz_within follow the fragment
  // traversal order.
  zero_main?: boolean;
  gap_c?: number;
  edge?: number;
  // Interval model (unconditional): exact surviving run
  // lengths and the within-ring horizontal rapids between runs.
  run_lens?: number[];
  horiz_within?: number;
  // First-segment phase excess (v426filledfirstsegphase +
  // v426filledreclipphase): sum over forward-flat runs of
  // firstSeg*scale + chord - |end-v2|, the amount flat+chord
  // over-prices the flown chord-to-second-vertex flat; v2 at
  // the 1 mm lattice on island-clipped rings, 2 mm elsewhere
  // (single subtraction). Subtracted from the ring's cutting
  // length; 0 for backward/closed runs.
  phase_excess?: number;
}

/** Band proof (v426polyislandbands; same helper/name as
 * v426pinchbandrecord on stack): true iff plan offset d
 * lies inside a classifier-emitted forming interval
 * (contour_bands_mm / collapse_bands_mm — form-after-null
 * bands above the single contour_max_mm / collapse_mm,
 * loopFormBandsMm; v426polypocketbands pocket form). A skip
 * predicate must not skip at such a d whatever the single
 * value says; bands never create a skip (null gaps between
 * bands are sampled null, not proven null). Hostile/stored
 * records: non-array, non-pair, non-finite, negative,
 * inverted, or >9999 intervals are ignored (price as
 * absent, never invented); at most 64 intervals read, so a
 * hostile record's over-charge is bounded by the one
 * contour it can resurrect. */
function bandFormsAt(bands: unknown, d: number): boolean {
  if (!Array.isArray(bands) || !Number.isFinite(d) || d < 0) return false;
  for (const b of bands.slice(0, 64)) {
    if (!Array.isArray(b) || b.length !== 2) continue;
    const [lo, hi] = b as [unknown, unknown];
    if (typeof lo !== "number" || typeof hi !== "number") continue;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
    if (lo < 0 || hi < lo || hi > 9999) continue;
    if (d >= lo && d <= hi) return true;
  }
  return false;
}

/** The island contour length at outward offset d, or null
 * when the contour vanishes (v426kinkislandjoins +
 * v426islandsteinerconcave composition). The generator
 * flies offsetLoop(island, +d): round joins at convex
 * corners, miter trim at concave, so the length is
 * perim + F*d with the classifier's contour_factor F
 * (2*pi convex — the Steiner form — less at concave
 * corners), except the sharp sum inside F prices a convex
 * kink junction at 2*tan(delta/2) where the flown join
 * arc is delta: kink_joins_out carries the emission
 * window per junction and the excess 2*tan(delta/2)-delta
 * subtracts before the 2*pi cap (kinkL30: flown 154.892
 * at d = 3.175 vs factor price 154.971, Steiner 156.254).
 * The subtraction needs F: without contour_factor the
 * cap-absorbed convex case (kink30 flown == Steiner
 * exact) is indistinguishable from the reflex case, and
 * subtracting from Steiner would under-price the convex
 * island by excess*d — so absent F prices Steiner as
 * today. A factor at the cap (6.283, the capped emission)
 * is likewise ambiguous — F_miter may sit above 2*pi with
 * the excess already absorbed — so no subtraction within
 * rounding of 2*pi (bounded over-price <= excess*d in
 * the small-deficit band); an uncapped factor either side
 * of the cap subtracts exactly. At d >= contour_max_mm
 * offsetLoop is null and the generator skips the contour
 * whole (island_too_small): null, no contour, no entry.
 * Absent/degenerate fields (stored/hand records) price
 * Steiner; bogus kink entries (non-finite, delta outside
 * (0, pi), empty window) subtract nothing.
 * A finite contour_max_mm is refuted — priced as absent —
 * when the record itself proves the contour never vanishes
 * (v426hostilecontourmax, islandchordprice §4.3): perim/bbox
 * prove an exact rectangle (the islandouterrect admission
 * tolerance) AND no concave factor witness stands (factor
 * absent on a stored record, degenerate, or capped at
 * 2*pi — the honest rect emission). A hostile max grafted
 * on such a record dropped the whole contour + entry the
 * generator flies (rect island -11.122 s EM9.53, circular
 * outer -10.152, finish -9.765). Honest vanish always
 * carries the concave witness (U 5.425, poly U 5.925/6.073,
 * chamfer+slit rect-proof coincidence 5.425/2.001), so a
 * factor below the cap keeps its vanish byte-identical —
 * including an L record (5.854, never vanishes) whose
 * hostile max is field-indistinguishable from the honest
 * bay form, the bounded residual. Circle-proof islands are
 * deliberately excluded: a max-only circle-proof record is
 * the poly-era legit vanish form (annulus pins,
 * islandconcavepolyvanish), trusted as today. */
function islandContourLen(
  isl: {
    perim_mm: number;
    bbox_mm?: [number, number, number, number];
    contour_factor?: number;
    contour_max_mm?: number;
    contour_bands_mm?: [number, number][];
    kink_joins_out?: [number, number, number][];
    short_segments?: number[];
    contour_shallow_excursions?: [number, number][];
  },
  d: number,
): number | null {
  const max = isl.contour_max_mm;
  if (typeof max === "number" && Number.isFinite(max) && max > 0 && d >= max) {
    const f = isl.contour_factor;
    const concaveWitness =
      typeof f === "number" && Number.isFinite(f) && f > 0 &&
      f < 2 * Math.PI - 0.0005;
    const b = isl.bbox_mm;
    let provenConvex = false;
    if (
      !concaveWitness && Array.isArray(b) && b.length === 4 &&
      b.every((v) => typeof v === "number" && Number.isFinite(v)) &&
      typeof isl.perim_mm === "number" && Number.isFinite(isl.perim_mm) &&
      isl.perim_mm > 0
    ) {
      const iw = Math.abs(b[2] - b[0]);
      const ih = Math.abs(b[3] - b[1]);
      const tol = Math.max(0.01, 0.002 * isl.perim_mm);
      provenConvex =
        iw > 0 && ih > 0 &&
        Math.abs(isl.perim_mm - 2 * (iw + ih)) <= tol;
    }
    if (!provenConvex && !bandFormsAt(isl.contour_bands_mm, d)) return null;
  }
  const steiner = isl.perim_mm + 2 * Math.PI * d;
  const f = isl.contour_factor;
  if (typeof f !== "number" || !Number.isFinite(f) || f <= 0) return steiner;
  let factor = f;
  // Aggregate guard (v426islandkinkagg, inwardkinkagg §4.2):
  // the island record carries no arc-count carrier, so the
  // count form cannot apply — contour_factor is the carrier.
  // Legit subtraction needs f below the cap band (emission
  // caps f at 2*pi; above the band the excess is already
  // absorbed or the record is hand-written) and a positive
  // factor after the excess (f <= 0 is already degenerate
  // above; a legit comb/gear either caps f or emits it
  // negative, both pricing Steiner today). Charged entries
  // mirror kinkjoinbogus's outer form: delta 0 or a
  // plausible join term (<= 1000), charged excess sum
  // <= 1000 (one loop); a malformed entry is bogus.
  // Gated-off entries are not charged and do not trigger.
  // Implausible prices Steiner (the absent-field fallback):
  // 600 x [0.524,0,9999] excess 7.397 > f 5.879 priced
  // 9.734 against Steiner 11.384 on base.
  if (f < 2 * Math.PI - 0.0005) {
    let excess = 0;
    for (const entry of Array.isArray(isl.kink_joins_out) ? isl.kink_joins_out : []) {
      if (!Array.isArray(entry)) return steiner;
      const [delta, dMin, dMax] = entry;
      if (
        Number.isFinite(dMin) && Number.isFinite(dMax) &&
        d >= dMin && d <= dMax
      ) {
        if (delta === 0) continue;
        if (!plausibleJoinTerm(delta)) return steiner;
        excess += 2 * Math.tan(delta / 2) - delta;
      }
    }
    if (!Number.isFinite(excess) || excess > DEGENERATE_CONTOUR_SHARP_CAP) {
      return steiner;
    }
    factor = f - excess;
    if (factor <= 0) return steiner;
  }
  let exact = isl.perim_mm + Math.min(factor, 2 * Math.PI) * d;
  // Shallow rectangular excursions (v426islandchannel-
  // record): notch/tab height h < d flies (4-pi)d over
  // the factor. Hostile entries price nothing; count
  // capped. Composition dedupe (islandshortseg): the
  // excursion's sides are also mixed short segments —
  // a stored/hand record carrying both must not charge
  // (4-pi)d twice, so two short entries matching each
  // charged excursion height are dropped below.
  const excursions = Array.isArray(isl.contour_shallow_excursions)
    ? isl.contour_shallow_excursions.slice(0, 256)
    : [];
  const excursionHeights: number[] = [];
  for (const entry of excursions) {
    if (!Array.isArray(entry)) continue;
    const [w, h] = entry;
    if (
      Number.isFinite(w) && Number.isFinite(h) &&
      w > 0 && h > 0 && w <= 10000 && h <= 10000 && h < d
    ) {
      exact += (4 - Math.PI) * d;
      excursionHeights.push(h);
    }
  }
  // Short segments (v426islandshortseg): mixed segment
  // R < d flies plain (2-pi/2)*d (band R >= d-0.05:
  // 2*(d-R)), factor path only, hostile prices nothing.
  if (Array.isArray(isl.short_segments)) {
    const shorts = [...isl.short_segments];
    for (const h of excursionHeights) {
      for (let k = 0; k < 2; k++) {
        const idx = shorts.findIndex(
          (r) => typeof r === "number" && Math.abs(r - h) <= 0.001,
        );
        if (idx >= 0) shorts.splice(idx, 1);
      }
    }
    for (const r of shorts) {
      if (typeof r !== "number" || !Number.isFinite(r) || r <= 0 || r >= d) continue;
      exact += r >= d - 0.05 ? 2 * (d - r) : (2 - Math.PI / 2) * d;
    }
  }
  return Number.isFinite(exact) && exact > 0 ? exact : steiner;
}

/** Signed distance to a rounded rect (bbox + corner radius):
 * negative inside. r=0 is a plain rect (a ledge). */
function roundedRectSdf(
  x: number, y: number,
  bbox: [number, number, number, number], r: number,
): number {
  const cx = (bbox[0] + bbox[2]) / 2, cy = (bbox[1] + bbox[3]) / 2;
  const hw = (bbox[2] - bbox[0]) / 2, hh = (bbox[3] - bbox[1]) / 2;
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) - r;
}

/** Analytic forbidden interval of one obstacle on one
 * axis-aligned ring edge, in ring-perimeter coordinates
 * (v426stabbingindex): the set {sdf <= clear} on the edge
 * is the rounded rect expanded by clear (radius r+clear)
 * intersected with the edge line — O(1), where the exact
 * path pays a ternary+bisect (~280 sdf evals). Returns
 * null when empty, the full edge when the analytic form
 * does not apply (non-axis edge, degenerate/hostile
 * obstacle, negative clear) so the caller falls back to
 * the exact path. Used only as a prefilter / covered-skip
 * bound: intervals that reach the price still come from
 * the exact ternary+bisect below, so endpoints are the
 * same floats as before. */
function edgeObstacleInterval(
  a: [number, number], b: [number, number],
  s0: number, len: number,
  ob: { bbox: [number, number, number, number]; r: number; clear: number },
): [number, number] | null {
  const full: [number, number] = [s0, s0 + len];
  const [bx0, by0, bx1, by1] = ob.bbox;
  if (
    !Number.isFinite(bx0) || !Number.isFinite(by0) ||
    !Number.isFinite(bx1) || !Number.isFinite(by1) ||
    !Number.isFinite(ob.r) || !Number.isFinite(ob.clear) ||
    ob.clear < 0 || ob.r < 0
  ) return full;
  const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
  const hw = (bx1 - bx0) / 2, hh = (by1 - by0) / 2;
  if (!(hw > 0) || !(hh > 0) || ob.r > hw || ob.r > hh) return full;
  const R = ob.r + ob.clear;
  if (a[1] === b[1]) {
    const qy = Math.abs(a[1] - cy) - (hh - ob.r);
    if (qy > R) return null;
    const qxMax = qy <= 0 ? R : Math.sqrt(Math.max(0, R * R - qy * qy));
    const half = hw - ob.r + qxMax;
    const xLo = Math.max(Math.min(a[0], b[0]), cx - half);
    const xHi = Math.min(Math.max(a[0], b[0]), cx + half);
    if (!(xHi > xLo)) return null;
    return a[0] <= b[0]
      ? [s0 + (xLo - a[0]), s0 + (xHi - a[0])]
      : [s0 + (a[0] - xHi), s0 + (a[0] - xLo)];
  }
  if (a[0] === b[0]) {
    const qx = Math.abs(a[0] - cx) - (hw - ob.r);
    if (qx > R) return null;
    const qyMax = qx <= 0 ? R : Math.sqrt(Math.max(0, R * R - qx * qx));
    const half = hh - ob.r + qyMax;
    const yLo = Math.max(Math.min(a[1], b[1]), cy - half);
    const yHi = Math.min(Math.max(a[1], b[1]), cy + half);
    if (!(yHi > yLo)) return null;
    return a[1] <= b[1]
      ? [s0 + (yLo - a[1]), s0 + (yHi - a[1])]
      : [s0 + (a[1] - yHi), s0 + (a[1] - yLo)];
  }
  return full;
}

/** Distance from a segment to a rect (0 on touch/cross). */
export function segRectDistEst(
  a: [number, number], b: [number, number],
  r: [number, number, number, number],
  // Caller only compares against this bound (v426filledperf):
  // a bbox separation past it proves the distance is too,
  // so the exact segment/rect computation is skipped.
  // The default is +Infinity (v426segrectsafeabove pin):
  // omitting the bound returns the exact distance, never
  // a bbox separation (the filledperf -Infinity default
  // returned the first axis separation, a lower bound).
  safeAbove = Infinity,
): number {
  // Non-finite geometry is bogus, not far away
  // (v426segrectsafeabove): a NaN endpoint with the
  // other axis separating would otherwise return that
  // axis's separation and read ledge-safe at the caller.
  // NaN reads not-safe in the caller's >= comparison.
  if (
    !Number.isFinite(a[0]) || !Number.isFinite(a[1]) ||
    !Number.isFinite(b[0]) || !Number.isFinite(b[1]) ||
    !Number.isFinite(r[0]) || !Number.isFinite(r[1]) ||
    !Number.isFinite(r[2]) || !Number.isFinite(r[3])
  ) return NaN;
  const sepX = Math.max(r[0] - Math.max(a[0], b[0]), Math.min(a[0], b[0]) - r[2]);
  if (sepX > safeAbove) return sepX;
  const sepY = Math.max(r[1] - Math.max(a[1], b[1]), Math.min(a[1], b[1]) - r[3]);
  if (sepY > safeAbove) return sepY;
  const ptSeg = (p: [number, number], s: [number, number], e: [number, number]) => {
    const dx = e[0] - s[0], dy = e[1] - s[1];
    const len2 = dx * dx + dy * dy;
    let t = len2 > 0 ? ((p[0] - s[0]) * dx + (p[1] - s[1]) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(p[0] - (s[0] + t * dx), p[1] - (s[1] + t * dy));
  };
  const corners: [number, number][] = [
    [r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]],
  ];
  const inside = (p: [number, number]) =>
    p[0] >= r[0] && p[0] <= r[2] && p[1] >= r[1] && p[1] <= r[3];
  if (inside(a) || inside(b)) return 0;
  let md = Infinity;
  for (let i = 0; i < 4; i++) {
    const c = corners[i]!, d = corners[(i + 1) % 4]!;
    const cross = (p: [number, number], q: [number, number], s2: [number, number]) =>
      (q[0] - p[0]) * (s2[1] - p[1]) - (q[1] - p[1]) * (s2[0] - p[0]);
    const d1 = cross(c, d, a), d2 = cross(c, d, b);
    const d3 = cross(a, b, c), d4 = cross(a, b, d);
    if (((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0))) return 0;
    md = Math.min(md, ptSeg(a, c, d), ptSeg(b, c, d), ptSeg(c, a, b), ptSeg(d, a, b));
  }
  // Absurd finite scale (~1e200+): cross products
  // overflow and md goes NaN even though the bbox
  // separation is a finite lower bound on the distance
  // (v426segrectsafeabove). Fall back to it — finite,
  // and any bound at or below it keeps its boolean.
  if (Number.isNaN(md)) {
    const sep = Math.max(sepX, sepY);
    if (Number.isFinite(sep) && sep > 0) return sep;
  }
  return md;
}

/** Island-record consistency (v426bogusislandfields,
 * boguswallgap §4.4): the refutable field inconsistencies a
 * stored/hand-written record can carry, checked where a
 * consumer trusts the field. The bbox must be finite with
 * non-negative spans (a slit island has one zero span); the
 * perim must be finite and at least 2*max(w, h) — a closed
 * curve's x-projection varies by 2w and its y-projection by
 * 2h, and the classifier's sampled-poly bbox only understates
 * the true spans, so the bound holds for honest records
 * (0.01 slack for 3 dp rounding). A perim ABOVE the bound is
 * unrefutable (a serpentine island in the same bbox) and
 * prices as today — decision-pinned v426perimtoolarge: a
 * comb in a 12x12 bbox (n teeth, width/gap 6/n mm) has exact
 * perim 26 + 22n, so any bbox-derived cap refutes a legit
 * island with thinner teeth, and no stored field bounds
 * tooth width; the absolute plausibleRecordPerim cap
 * (<= 1e6, wired at every island consumer including the
 * filled vanishing-runs branch) is the only upper bound.
 * `islandEntryConsistent` adds the entry
 * fields the pocket branches read: start finite and within
 * the bbox expanded by 11% of each span + 0.01 — the sampled
 * bbox (wireSamplePoints i/12, edge ends excluded) can inset
 * an honest start vertex by up to ~1/10 of the span, but a
 * start farther out is hand-written nonsense whose entry
 * rapid is phantom (measured +58.6 s filled / +40 s island
 * branch for a start 1000 mm away; a NaN start poisoned the
 * filled total to NaN, an Infinity perim to Infinity) — and
 * outward finite unit (the guard both pocket branches
 * already carried). estFinish reads perim only, so it checks
 * the perim form alone; the planner clip reads wall_gap_mm
 * only and is untouched. */
function islandPerimConsistent(isl: IslandRec): boolean {
  const b = isl.bbox_mm;
  // No usable bbox: the perim is unrefuted, not refuted — it
  // prices as today (the finish clip pins: hand-written
  // nonsense must not zero a flown finish). The entry form
  // below separately requires a usable bbox, since it reads
  // the start against it.
  if (
    !Array.isArray(b) || b.length !== 4 ||
    !b.every((v) => typeof v === "number" && Number.isFinite(v))
  ) {
    return (
      typeof isl.perim_mm === "number" &&
      Number.isFinite(isl.perim_mm) &&
      isl.perim_mm > 0
    );
  }
  // Span magnitudes: a reversed-corner bbox is hand-written,
  // but its spans still bound the perim (the finish clip
  // pins price such records as today; only the bound is
  // checked here).
  return (
    typeof isl.perim_mm === "number" &&
    Number.isFinite(isl.perim_mm) &&
    isl.perim_mm > 0 &&
    isl.perim_mm >=
      2 * Math.max(Math.abs(b[2] - b[0]), Math.abs(b[3] - b[1])) - 0.01
  );
}
function islandEntryConsistent(isl: IslandRec): boolean {
  if (!islandPerimConsistent(isl)) return false;
  const b = isl.bbox_mm;
  if (
    !Array.isArray(b) || b.length !== 4 ||
    !b.every((v) => typeof v === "number" && Number.isFinite(v)) ||
    (b[2] === b[0] && b[3] === b[1])
  ) return false;
  const s = isl.start_mm;
  const o = isl.outward_mm;
  if (
    !Array.isArray(s) || s.length !== 2 ||
    !s.every((v) => typeof v === "number" && Number.isFinite(v)) ||
    !Array.isArray(o) || o.length !== 2 ||
    !o.every((v) => typeof v === "number" && Number.isFinite(v)) ||
    Math.abs(Math.hypot(o[0], o[1]) - 1) > 0.01
  ) return false;
  const slackX = 0.11 * Math.abs(b[2] - b[0]) + 0.01;
  const slackY = 0.11 * Math.abs(b[3] - b[1]) + 0.01;
  return (
    s[0] >= Math.min(b[0], b[2]) - slackX &&
    s[0] <= Math.max(b[0], b[2]) + slackX &&
    s[1] >= Math.min(b[1], b[3]) - slackY &&
    s[1] <= Math.max(b[1], b[3]) + slackY
  );
}

/** Filled pocket, as generated (V3.14 leftovers, item 1):
 * the pocket outline carries narrow notches (a child
 * pocket's opening) that the generator fills as ledges,
 * then splits each ring into the runs outside the ledges.
 * Each run is traversed TWICE per level (ramp + flat) with
 * a clearance entry per run, and the flat traversal
 * re-enters from the run's end to its start across the
 * chord — so the cutting length per level is
 * sum(hypot(runLen, rampDrop) + runLen) + sum(chord), not
 * the ring length, and the entries scale with the run
 * count. The generator flies that chord only where it is
 * ledge-safe (exact distance to every ledge >= toolR -
 * 0.01; v426kookgougefix — a ledge-crossing chord flattens
 * backward instead, v426kookgouge). Rings
 * shrink by the filled outline's shrink factor S
 * (P_filled - S*d), not 2*pi. The caller passes the
 * guarded factor (shrinkFactor): a degenerate shrink
 * arrives as Steiner, never raw.
 * Island contours (v426filledisland, ramphoriz §4.5): the
 * generator flies every island contour after the runs, per
 * level, re-entered from clearance with the same ramp +
 * flat entry as a run — priced here as one extra run per
 * island (contour length island perim + 2*pi*(toolR +
 * allowance), the island branch's Steiner form; start at
 * start_mm + (toolR + allowance)*outward), with the
 * sequence horizontals run-end -> contour -> ... -> next
 * level's first run. Records must match island_count and
 * be complete (the island branch's guards); otherwise no
 * island term at all — never invented.
 * Interval ring model (v426filledislandclip +
 * v426filledbandchord, gate flipped unconditional at
 * stack): every ring prices from the interval model —
 * rect ring (bbox inset d) minus forbidden intervals
 * where the centre path comes within toolR - 0.01 of a
 * finite ledge rect (ringRuns' keep rule) or wallOff -
 * 0.01 of a valid island (pocketRings' islandKeep),
 * unioned on the ring perimeter. Survivors are runs
 * (lengths scaled by ringLen/rectPerim); each run's chord
 * prices only when ledge-safe, else it flattens backward;
 * zero-run rings drop from the sequence. An island's
 * shape is the rounded rect its record implies (corner
 * radius clamped [0, min(W,H)/2]). The band model it
 * replaces over-priced filled-only slots by +18..33 s.
 * Combo pins 116.925/137.566/113.006, filled-only control
 * 110.957 (filled_band_chord / filled_island_contour;
 * composed first-segment phase, step-selected 1 mm island /
 * 2 mm non-island).
 * Gapless/narrow-gap ledges (v426singleledgeclip decision
 * record, filledmultibandclip §4.2): the band model's
 * participating-edge gate — a gapless edge's near ring
 * pricing unclipped — has no counterpart here; every ledge
 * rect forbids its interval whether or not a fragment
 * survives in the gap (divider gap 0..4 est invariant at
 * flown +0.059; filled_single_ledge_clip). Do not
 * reintroduce a participation condition on the obstacle
 * set.
 * Vanishing runs (v426filledlocusvanish, subsuming
 * v426filledvanishentry's square-form bbox proof):
 * true-distance locus/joint coverage of the genWallOff-
 * inset rect by ledges + exact-shape islands proves no
 * run survives; island contours alone, first flat-only
 * per level; no valid island => 0.
 * Sampler-missed fragments (v426filledsamplerfrag): a
 * surviving interval flies only when a clipRing sample
 * (2 mm step from each ring segment start) lands inside
 * it; a sub-step fragment between samples never flies
 * and prices no run/entry/chord. Rect-ring lattice;
 * island-clipped rings exempt (pocketRings re-segments
  * at its 1 mm island clip, changing the phase).
  * Combo pins 116.925/137.566/113.006, filled-only control
  * 110.957 (filled_band_chord / filled_island_contour;
  * composed first-segment phase, step-selected 1 mm island /
  * 2 mm non-island).
  * Vanishing runs (v426filledvanishentry): ledge coverage
  * of bbox proves no run survives; island contours alone,
  * first flat-only per level; no valid island => 0.
  * Island-lattice phase (v426filledreclipphase, composed
  * with v426filledfirstsegphase): a forward run flies
  * end -> v2 + (len - firstSeg); v2 is the next lattice
  * point at 1 mm on an island-clipped ring and at 2 mm
  * on any other ring — single subtraction, step selection,
  * never both. Ledge/island 0.25 mm re-clip: census 0
  * ledge re-clip runs, island signature <=2/241 short
  * runs — no term, bound in filled_reclip_phase.test.ts.
  * First-segment phase (v426filledfirstsegphase): the
  * forward flat flies end -> second vertex, so flat+chord
  * over-prices by firstSeg + chord - |end-v2| per forward
  * run (in [0, 2*firstSeg]; ~firstSeg corner-wrapping,
  * 2*firstSeg straight). v2 is the next point of clipRing's
  * 2 mm sample lattice (per-edge spacing len/ceil(len/2),
  * corner-anchored) after the run start on the rect ring —
  * exact on rect outlines, spacing-bounded elsewhere.
  * Backward/closed runs carry no excess.
  * Re-prime census (v426filledislandcontours, ramphoriz
  * §4.5): premise refuted on ce75833 — contours priced
  * above, rings island-clipped, dispatch-fail forms price
  * contour entries on the fallthrough; census decision
  * pin filled_island_contours_census.test.ts. */
function estPocketFilled(
  layer: PlanInputLayer,
  tool: PlanTool,
  st: ToolplanSettings,
  ledges: PocketNotch[],
  bbox: [number, number, number, number],
  shrink: number,
  allowance: number,
  overcutMm = 0.0,
  trimRecords?: FilledTrimRecord[],
  trimShrink?: number,
): number {
  const e = layer.est;
  const perim = e.perimeter_mm ?? 0;
  const depth = depthMm(layer);
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const stepdown = Math.max(estStepdownMm(tool), 0.1);
  const stepover = Math.max(tool.stepover_mm, 0.1);
  // Band rings step at the generator's ring pitch, not raw
  // stepover (v426bullfilledpitch, bullslotpitch §4.2): a
  // bull-nose / wide-stepover flat flies floorR-pitched
  // rings (15 vs 7 priced on the 60x40 top-slot loop,
  // est 63.990 = flat vs 113.480 flown). Helper adopted
  // from v426bullmrrpitch verbatim for stack dedup.
  const pitch = estPocketPitchMm(tool, stepover);
  const toolR = tool.dia_mm / 2.0;
  const gap = clearanceGapMm(layer, st);
  // Generator wall offset (v426filledovercut, ringcount-
  // hostiletool §4.1): buildPocket flies filled rings at
  // toolR + allowance - overcut - 0.01 (overcut > 0), so
  // ring count/lengths and the island clip clearance
  // (wallOff - 0.01) read it here as the else/island
  // branches do; overcut 0 is byte-identical. The ledge
  // clip (toolR - 0.01) and island contours
  // (toolR + allowance) stay overcut-blind — the generator
  // clips/contours at those offsets regardless. Non-finite
  // overcut reads as 0 in this branch (the entry guard
  // pricing it 0 is ringcounthostiletool's, composing
  // upstream); negative reads raw, as the else branch.
  const overcut = Number.isFinite(overcutMm) ? overcutMm : 0.0;
  // wallOff stays the island-contour offset (toolR +
  // allowance, overcut-blind); rings/clip read genWallOff
  // below (cohort composition: filledlocusvanish locus +
  // filledovercut clip clearance).
  const wallOff = toolR + allowance;
  const genWallOffRaw = wallOff - overcut - (overcut > 0 ? 0.01 : 0);
  const nPasses = passes(depth, stepdown);
  const pFilled = perim - ledges.reduce((s, n) => s + (n.orig_mm - n.mouth_mm), 0);
  // Filled ring length (v426filledtipaddback): the linear
  // filled-perimeter form plus the filled outline's
  // tangent-arc add-back at the ring's offset, only while
  // the baseline is the miter shrink itself (a degenerate or
  // trimmed-spike shrink reaches here as Steiner — `shrink`
  // is the caller's guarded factor — and is not corrected)
  // and the linear ring is positive (a vanished ring stays
  // vanished). The band model allocates the whole add-back
  // to the surviving runs and the interval model scales it
  // with the surviving fraction; which run an arc sits in is
  // not carried (filed bound, battery §4).
  const filledTips =
    plausibleShrink(e.shrink) && shrink === shrinkFactor(e.shrink)
      ? e.filled_tip_arcs
      : undefined;
  const filledTipRingLen = (d: number): number => {
    const linear = pFilled - shrink * d;
    return linear > 0
      ? Math.max(0.0, linear + filledTipDelta(filledTips, d, pFilled))
      : 0.0;
  };
  // Filled-loop trim knots (v426filledtrimknots): ring length
  // is the filled contour P(d) when the classifier measured
  // a trim regime on this filled set, else today's linear
  // pFilled - shrink*d byte-identical.
  const filledRingLen = (d: number): number =>
    filledTrimContour(trimRecords, 2 * toolR, d, pFilled, trimShrink ?? shrink) ??
    filledTipRingLen(d);
  // Kinked filled arc (v426filledkinkedarc): ring lengths
  // price the whole-contour delta over the linear baseline,
  // only while every candidate notch fills (the record is
  // computed on the all-candidate spliced outline), the
  // guarded shrink is the plausible shrink itself (a
  // Steiner/trimmed baseline stands), and the linear ring
  // is positive. Band model: the whole delta lands on the
  // surviving runs; interval model: run lengths scale by
  // ringLen/rectPerim, so the delta allocates by surviving
  // fraction (allocation modelled, not located).
  const kinkApplies =
    ledges.length > 0 &&
    ledges.length === (e.notches?.length ?? 0) &&
    plausibleShrink(e.shrink, 1) &&
    Math.abs(shrink - e.shrink) <= 0.001;
  const ringLenAt = (d: number): number => {
    const linear = Math.max(0.0, pFilled - shrink * d);
    if (kinkApplies && linear > 0) {
      const delta = filledKinkDelta(e, d, pFilled);
      // Kink whole-contour form supersedes trim knots /
      // tip add-back / signed shrink — never adds (§4.1).
      if (delta !== null) return Math.max(0.0, linear + delta);
    }
    return filledTrimContour(
      trimRecords, 2 * toolR, d, pFilled, trimShrink ?? shrink,
    ) ?? filledRingLen(d);
  };
  const [x0, y0, x1, y1] = bbox;
  const W = x1 - x0;
  const H = y1 - y0;
  // Vanishing runs (see the header note): locus/joint
  // coverage proves no run survives; price the island
  // contours alone, first flat-only per level.
  if (
    ledges.length >= 1 && ledges.length <= 8 &&
    Number.isFinite(depth) && depth > 0 &&
    Number.isFinite(allowance) && allowance >= 0 &&
    Number.isFinite(overcutMm) && overcutMm >= 0 &&
    Number.isFinite(toolR) && toolR > 0.03 &&
    [x0, y0, x1, y1].every(Number.isFinite) &&
    W > 0 && H > 0 && W <= 10000 && H <= 10000 &&
    (e.child_outers?.length ?? 0) === 0 &&
    ledges.every((n) =>
      n.bbox_mm.every(Number.isFinite) &&
      n.bbox_mm[2] >= n.bbox_mm[0] && n.bbox_mm[3] >= n.bbox_mm[1])
  ) {
    const genWallOff = wallOff - (overcutMm > 0 ? overcutMm + 0.01 : 0);
    const lx0 = x0 + genWallOff, ly0 = y0 + genWallOff;
    const lx1 = x1 - genWallOff, ly1 = y1 - genWallOff;
    const islandRecs0 = e.islands ?? null;
    const validIslands =
      islandRecs0 !== null &&
      islandRecs0.length > 0 && islandRecs0.length <= 32 &&
      islandRecs0.length === (e.island_count ?? 0) &&
      islandRecs0.every((isl) => plausibleIslandRecord(isl))
        ? islandRecs0
        : [];
    // Forbidden zones at true distance, 0.02 inside the
    // keep thresholds (toolR - 0.01 ledge, genWallOff - 0.01
    // island) for record rounding + strictness.
    const rectDist = (
      px: number, py: number,
      r: [number, number, number, number],
    ) => Math.hypot(
      Math.max(r[0] - px, 0, px - r[2]),
      Math.max(r[1] - py, 0, py - r[3]),
    );
    const obstacles: { dist: (px: number, py: number) => number; thr: number }[] =
      ledges.map((n) => ({
        dist: (px: number, py: number) => rectDist(px, py, n.bbox_mm),
        thr: toolR - 0.03,
      }));
    for (const isl of validIslands) {
      const iw = isl.bbox_mm[2] - isl.bbox_mm[0];
      const ih = isl.bbox_mm[3] - isl.bbox_mm[1];
      if (Math.abs(isl.perim_mm - 2 * (iw + ih)) <= 0.01) {
        // Exact rectangle: clip zone is the rect's distance.
        obstacles.push({
          dist: (px, py) => rectDist(px, py, isl.bbox_mm),
          thr: genWallOff - 0.03,
        });
      } else if (
        Math.abs(iw - ih) <= 0.01 &&
        Math.abs(isl.perim_mm - Math.PI * iw) <= 0.01
      ) {
        // Exact circle: clip zone is the disc's distance.
        const cx = (isl.bbox_mm[0] + isl.bbox_mm[2]) / 2;
        const cy = (isl.bbox_mm[1] + isl.bbox_mm[3]) / 2;
        const r = iw / 2;
        obstacles.push({
          dist: (px, py) => Math.max(0, Math.hypot(px - cx, py - cy) - r),
          thr: genWallOff - 0.03,
        });
      }
      // Non-exact shape: no joint term from this island —
      // its clip zone is unprovable, never invented.
    }
    let covered = lx1 > lx0 && ly1 > ly0;
    if (covered) {
      // Subdivision: a sample point no obstacle covers
      // refutes coverage at once; a cell one obstacle
      // covers at its corners is covered whole (convex
      // distance); anything else splits. Node cap and
      // minimum cell fail conservative (price as before).
      const stack: [number, number, number, number][] = [[lx0, ly0, lx1, ly1]];
      let nodes = 0;
      while (stack.length > 0 && covered) {
        if (++nodes > 40000) { covered = false; break; }
        const [cx0, cy0, cx1, cy1] = stack.pop()!;
        const samples: [number, number][] = [
          [cx0, cy0], [cx1, cy0], [cx0, cy1], [cx1, cy1],
          [(cx0 + cx1) / 2, (cy0 + cy1) / 2],
        ];
        if (samples.some(([px, py]) =>
          !obstacles.some((ob) => ob.dist(px, py) <= ob.thr))) {
          covered = false;
          break;
        }
        const cellCovered = obstacles.some((ob) =>
          samples.slice(0, 4).every(([px, py]) => ob.dist(px, py) <= ob.thr));
        if (cellCovered) continue;
        if (cx1 - cx0 <= 0.005 && cy1 - cy0 <= 0.005) {
          covered = false;
          break;
        }
        if (cx1 - cx0 >= cy1 - cy0) {
          const mx = (cx0 + cx1) / 2;
          stack.push([cx0, cy0, mx, cy1], [mx, cy0, cx1, cy1]);
        } else {
          const my = (cy0 + cy1) / 2;
          stack.push([cx0, cy0, cx1, my], [cx0, my, cx1, cy1]);
        }
      }
    }
    if (covered) {
      // Same entry-consistency guard as every other island
      // consumer (v426perimtoolarge): plausibleIslandRecord
      // carries the absolute perim cap, but a sub-floor perim
      // or a far start must not price its phantom contour /
      // horizontal here either — all-or-nothing, as below.
      if (!validIslands.every((isl) => islandEntryConsistent(isl))) return 0;
      const contours = validIslands.flatMap((isl) => {
        const contourLen = islandContourLen(isl, wallOff);
        return contourLen === null ? [] : [{ isl, contourLen }];
      });
      if (contours.length === 0) return 0;
      const rampDrop = Math.max(0.0, Math.min(stepdown, depth));
      let cutPerLevel = 0.0;
      let horizPerLevel = 0.0;
      let prevStart: [number, number] | null = null;
      for (const { isl, contourLen } of contours) {
        cutPerLevel += contourLen;
        const start: [number, number] = [
          isl.start_mm[0] + wallOff * isl.outward_mm[0],
          isl.start_mm[1] + wallOff * isl.outward_mm[1],
        ];
        if (prevStart !== null) {
          // Later contours re-enter full: ramp excess,
          // horizontal from the previous contour's start.
          cutPerLevel += Math.hypot(contourLen, rampDrop);
          horizPerLevel += Math.hypot(start[0] - prevStart[0], start[1] - prevStart[1]);
        }
        prevStart = start;
      }
      let plungeS = 0.0;
      let rapidS = 0.0;
      for (let li = 0; li < nPasses; li++) {
        const levelDepth = Math.min((li + 1) * stepdown, depth);
        const prevDepth = li === 0 ? 0.0 : Math.min(li * stepdown, depth);
        const entryDepth = Math.min(prevDepth, Math.max(0.0, levelDepth - stepdown));
        plungeS += (gap + entryDepth) / plunge;
        rapidS += (gap + levelDepth) / RAPID_MM_S;
      }
      return (
        (nPasses * cutPerLevel) / feed +
        (contours.length - 1) * plungeS +
        contours.length * rapidS +
        (nPasses * horizPerLevel) / RAPID_MM_S
      );
    }
  }
  // Island records, validated once (the island branch's
  // guards): complete records matching island_count, else
  // no island term at all — never invented. A degenerate
  // bbox cannot clip or contour, so it fails safe too.
  const islandRecs = e.islands ?? null;
  const islands =
    islandRecs !== null &&
    islandRecs.length > 0 &&
    islandRecs.length === (e.island_count ?? 0) &&
    islandRecs.every((isl) => plausibleIslandRecord(isl) && islandEntryConsistent(isl))
      ? islandRecs
      : [];
  const ledgeRects: [number, number, number, number][] = ledges.map((n) => [
    Math.min(n.bbox_mm[0], n.bbox_mm[2]), Math.min(n.bbox_mm[1], n.bbox_mm[3]),
    Math.max(n.bbox_mm[0], n.bbox_mm[2]), Math.max(n.bbox_mm[1], n.bbox_mm[3]),
  ]);
  // Ledge boxes for the chord safety check, identical-
  // deduped (the check is an every over the set).
  const ledgeBoxes: [number, number, number, number][] = [];
  {
    const seen = new Set<string>();
    for (const rect of ledgeRects) {
      const key = rect.join(",");
      if (!seen.has(key)) { seen.add(key); ledgeBoxes.push(rect); }
    }
  }
  // Interval ring model (unconditional, see header).
  // Obstacles with their offset geometry precomputed
  // (v426filledperf): sdf(p) <= clear is the rounded rect
  // with bbox expanded by clear and corner radius
  // r + clear, corner centres inset r from the original
  // bbox — so an axis-aligned ring edge's forbidden
  // interval is analytic (central band: the expanded
  // span; corner band: centre span +- sqrt(R^2 - dy^2)),
  // replacing an 80-step ternary + two 60-step bisections
  // (~282 sdf evals) per edge x obstacle pair, which cost
  // ~6-25 ms per est call. The analytic root is the same
  // root the bisection converged to, at float-rounding
  // scale. Non-analytic records (clear < 0, inverted or
  // non-finite bbox, r past the half-extent) keep the
  // ternary/bisect path below verbatim, so hostile
  // records price exactly as before. The interval model
  // is unconditional (filledbandchord), so the obstacles
  // gate flipped with it: ledge obstacles price
  // filled-only rings too, islands or not.
  const obstacles = [
    ...ledgeRects.map((rect) => ({
      bbox: rect, r: 0, clear: toolR - 0.01, island: false,
    })),
    ...islands.map((isl) => {
      const iw = isl.bbox_mm[2] - isl.bbox_mm[0];
      const ih = isl.bbox_mm[3] - isl.bbox_mm[1];
      const r = Math.max(0, Math.min(Math.min(iw, ih) / 2,
        (2 * (iw + ih) - isl.perim_mm) / (8 - 2 * Math.PI)));
      return { bbox: isl.bbox_mm, r, clear: genWallOffRaw - 0.01, island: true };
    }),
  ].map((ob) => {
    const [bx0, by0, bx1, by1] = ob.bbox;
    const analytic =
      ob.clear >= 0 && ob.r >= 0 &&
      bx0 <= bx1 && by0 <= by1 &&
      ob.r <= (bx1 - bx0) / 2 && ob.r <= (by1 - by0) / 2 &&
      [bx0, by0, bx1, by1, ob.r, ob.clear].every(Number.isFinite);
    return {
      ...ob, analytic,
      ex0: bx0 - ob.clear, ey0: by0 - ob.clear,
      ex1: bx1 + ob.clear, ey1: by1 + ob.clear,
      bigR: ob.r + ob.clear,
      cx0: bx0 + ob.r, cx1: bx1 - ob.r,
      cy0: by0 + ob.r, cy1: by1 - ob.r,
    };
  }).filter((ob, i, all) =>
    all.findIndex((o) =>
      o.bbox.join(",") === ob.bbox.join(",") && o.r === ob.r &&
      o.clear === ob.clear && o.island === ob.island) === i);
  // Interval ring model (unconditional, see header): rect
  // ring at inset d, forbidden intervals from ledges and
  // islands unioned on its perimeter; survivors are runs.
  // Allocation-lean scratch (v426intervalringalloc): flat
  // [start, end, ...] buffers for the forbidden / merged /
  // surviving intervals, reused across the rings of one est
  // call (reset by length per ring) instead of a tuple
  // array per ring. They are never retained in a returned
  // ring — run_lens / first_start / last_end stay fresh —
  // so no state carries across rings or calls. Arithmetic
  // and interval order are unchanged (stable insertion sort
  // by start then end, the tuple sort's order); prices are
  // bit-identical. Composes with filledperf's analytic
  // intervals / hoisted obstacles / scalar edges, which
  // leave these three arrays as the remaining per-ring
  // allocation.
  const forbScratch: number[] = [];
  const mergedScratch: number[] = [];
  const survScratch: number[] = [];
  // Sequence rotation (v426filledseqrotation): the
  // generator flies a ring's runs in ring order from the
  // outline's start vertex, wrap run last (clipRing), and
  // a closed ring starts at the inset corner matching the
  // outline start. The surviving-interval order below
  // starts after the first forbidden interval, which
  // coincides with the generator order only for a
  // bottom-left start (identity, censused Dec 11 2026:
  // replica horiz == flown horiz at every corner on the
  // clean forms; two-top 300x40 BR rotation +6.148 s
  // flown, multi4 120x80 +1.729). Rotate the run order
  // when the start record (loop_rings[0].start_mm, the
  // classifier's general emission; est.start_mm only with
  // islands) sits on a bbox corner other than bottom-
  // left. Absent / non-corner / hostile starts, and a
  // clockwise winding (conventional flip unmodelled),
  // price byte-identical to the unrotated order.
  const startCorner = ((): { sx: boolean; sy: boolean } | null => {
    if (e.winding_ccw === false) return null;
    const ringsRec = e.loop_rings;
    const s =
      Array.isArray(ringsRec) && ringsRec.length === 1
        ? ringsRec[0]?.start_mm
        : ringsRec === undefined
          ? e.start_mm
          : undefined;
    if (
      !Array.isArray(s) || s.length !== 2 ||
      !s.every((v) => typeof v === "number" && Number.isFinite(v)) ||
      ![x0, y0, x1, y1].every(Number.isFinite) || !(x1 > x0) || !(y1 > y0)
    ) return null;
    const nearX0 = Math.abs(s[0]! - x0) <= 0.01;
    const nearX1 = Math.abs(s[0]! - x1) <= 0.01;
    const nearY0 = Math.abs(s[1]! - y0) <= 0.01;
    const nearY1 = Math.abs(s[1]! - y1) <= 0.01;
    if ((!nearX0 && !nearX1) || (!nearY0 && !nearY1)) return null;
    if (nearX0 && nearY0) return null; // bottom-left: identity
    return { sx: nearX1, sy: nearY1 };
  })();
  const intervalRing = (d: number): FilledRing => {
    const rx0 = x0 + d, ry0 = y0 + d, rx1 = x1 - d, ry1 = y1 - d;
    // Scalar edges (v426filledperf): the four axis-aligned
    // ring edges in order, lengths |dx|/|dy| (the hypot of
    // an axis-aligned segment), no per-ring corner/edge
    // object allocation. Arithmetic order is unchanged.
    const ew = Math.abs(rx1 - rx0), eh = Math.abs(ry1 - ry0);
    const rectPerim = ew + eh + ew + eh;
    const ringLen = ringLenAt(d);
    const base: FilledRing = {
      runs: 0, clipped: ringLen, along_len: Math.max(0, rx1 - rx0),
      chord: 0.0, type: "closed",
      a_lo: rx0, a_hi: rx1, cross_lo: ry0, cross_hi: ry1,
      first_start: [rx0, ry0], last_end: [rx0, ry0],
      run_lens: [], horiz_within: 0.0, phase_excess: 0.0,
    };
    if (rx1 < rx0 || ry1 < ry0) return base;
    if (rectPerim <= 0) return base;
    const pointAt = (sv: number): [number, number] => {
      let t = ((sv % rectPerim) + rectPerim) % rectPerim;
      // Edge walk: (rx0,ry0)->(rx1,ry0)->(rx1,ry1)->
      // (rx0,ry1)->(rx0,ry0), lengths ew/eh/ew/eh.
      if (t <= ew) {
        const u = ew > 0 ? Math.min(1, t / ew) : 0;
        return [rx0 + (rx1 - rx0) * u, ry0];
      }
      t -= ew;
      if (t <= eh) {
        const u = eh > 0 ? Math.min(1, t / eh) : 0;
        return [rx1, ry0 + (ry1 - ry0) * u];
      }
      t -= eh;
      if (t <= ew) {
        const u = ew > 0 ? Math.min(1, t / ew) : 0;
        return [rx1 + (rx0 - rx1) * u, ry1];
      }
      t -= ew;
      const u = eh > 0 ? Math.min(1, t / eh) : 0;
      return [rx0, ry1 + (ry0 - ry1) * u];
    };
    const forbidden = forbScratch;
    forbidden.length = 0;
    // Whether an island clips this ring (v426filledsamplerfrag
    // + v426filledreclipphase): pocketRings then re-segments
    // the ring at its 1 mm island clip before the 2 mm ledge
    // clip, so sampler fragments on such a ring keep pricing
    // (phase re-segmented) and its forward runs carry the
    // 1 mm lattice phase, not the 2 mm one.
    let islandClips = false;
    let s0 = 0;
    for (let ei = 0; ei < 4; ei++) {
      const ax = ei === 1 || ei === 2 ? rx1 : rx0;
      const ay = ei >= 2 ? ry1 : ry0;
      const bx = ei === 0 || ei === 1 ? rx1 : rx0;
      const by = ei === 1 || ei === 2 ? ry1 : ry0;
      const edLen = ei % 2 === 0 ? ew : eh;
      if (edLen > 0) {
        for (const ob of obstacles) {
          if (ob.analytic) {
            // Forbidden interval of this axis-aligned edge
            // against the expanded rounded rect, in edge
            // parameter t (see the obstacle note above).
            let lo: number, hi: number, t0: number, t1: number;
            if (ay === by) {
              const y = ay;
              if (y < ob.ey0 || y > ob.ey1) continue;
              let ix0: number, ix1: number;
              if (y >= ob.cy0 && y <= ob.cy1) {
                ix0 = ob.ex0; ix1 = ob.ex1;
              } else {
                const dy = y < ob.cy0 ? ob.cy0 - y : y - ob.cy1;
                const dx = Math.sqrt(Math.max(0, ob.bigR * ob.bigR - dy * dy));
                ix0 = ob.cx0 - dx; ix1 = ob.cx1 + dx;
              }
              lo = Math.max(ix0, Math.min(ax, bx));
              hi = Math.min(ix1, Math.max(ax, bx));
              if (!(hi > lo)) continue;
              t0 = ax < bx ? (lo - ax) / edLen : (ax - hi) / edLen;
              t1 = ax < bx ? (hi - ax) / edLen : (ax - lo) / edLen;
            } else {
              const x = ax;
              if (x < ob.ex0 || x > ob.ex1) continue;
              let iy0: number, iy1: number;
              if (x >= ob.cx0 && x <= ob.cx1) {
                iy0 = ob.ey0; iy1 = ob.ey1;
              } else {
                const dx = x < ob.cx0 ? ob.cx0 - x : x - ob.cx1;
                const dy = Math.sqrt(Math.max(0, ob.bigR * ob.bigR - dx * dx));
                iy0 = ob.cy0 - dy; iy1 = ob.cy1 + dy;
              }
              lo = Math.max(iy0, Math.min(ay, by));
              hi = Math.min(iy1, Math.max(ay, by));
              if (!(hi > lo)) continue;
              t0 = ay < by ? (lo - ay) / edLen : (ay - hi) / edLen;
              t1 = ay < by ? (hi - ay) / edLen : (ay - lo) / edLen;
            }
            if (t1 > t0) {
              forbidden.push(s0 + t0 * edLen, s0 + t1 * edLen);
              if (ob.island) islandClips = true;
            }
            continue;
          }
          if (ob.clear >= 0 && segRectDistEst([ax, ay], [bx, by], ob.bbox, ob.clear) > ob.clear) continue;
          // f(t) = sdf - clear along the edge is convex
          // (distance to a convex set): ternary minimum,
          // then bisect each root.
          const f = (t: number) => roundedRectSdf(
            ax + (bx - ax) * t,
            ay + (by - ay) * t, ob.bbox, ob.r) - ob.clear;
          let lo = 0, hi = 1;
          for (let i = 0; i < 80; i++) {
            const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
            if (f(m1) < f(m2)) hi = m2; else lo = m1;
          }
          const tMin = (lo + hi) / 2;
          if (f(tMin) > 0) continue;
          const root = (a: number, b: number) => {
            // f(a) > 0 >= f(b) or the mirror; bisect to f=0.
            for (let i = 0; i < 60; i++) {
              const m = (a + b) / 2;
              if ((f(m) > 0) === (f(a) > 0)) a = m; else b = m;
            }
            return (a + b) / 2;
          };
          const t0 = f(0) <= 0 ? 0 : root(0, tMin);
          const t1 = f(1) <= 0 ? 1 : root(1, tMin);
          if (t1 > t0) {
            forbidden.push(s0 + t0 * edLen, s0 + t1 * edLen);
            if (ob.island) islandClips = true;
          }
        }
      }
      s0 += edLen;
    }
    // Stable insertion sort of the flat pairs by start,
    // then end (the tuple sort's comparator order; pair
    // count is at most 4 edges x obstacles, so O(n^2) on a
    // handful of pairs beats allocating a sort closure).
    for (let i = 2; i < forbidden.length; i += 2) {
      const a = forbidden[i]!, b = forbidden[i + 1]!;
      let j = i - 2;
      while (j >= 0 && (forbidden[j]! > a ||
        (forbidden[j] === a && forbidden[j + 1]! > b))) {
        forbidden[j + 2] = forbidden[j]!;
        forbidden[j + 3] = forbidden[j + 1]!;
        j -= 2;
      }
      forbidden[j + 2] = a;
      forbidden[j + 3] = b;
    }
    const merged = mergedScratch;
    merged.length = 0;
    for (let i = 0; i < forbidden.length; i += 2) {
      const a = forbidden[i]!, b = forbidden[i + 1]!;
      const last = merged.length - 2;
      if (last >= 0 && a <= merged[last + 1]! + 1e-9) {
        merged[last + 1] = Math.max(merged[last + 1]!, b);
      } else merged.push(a, b);
    }
    // Surviving intervals on the circle; a wrap interval
    // (forbidden touching both 0 and rectPerim) leaves one
    // surviving arc, handled by the complement walk.
    const surviving = survScratch;
    surviving.length = 0;
    if (merged.length === 0) {
      surviving.push(0, rectPerim);
    } else {
      for (let i = 0; i < merged.length; i += 2) {
        const end = merged[i + 1]!;
        const nxtStart = i + 2 < merged.length
          ? merged[i + 2]! : merged[0]! + rectPerim;
        if (nxtStart > end + 1e-9) surviving.push(end, nxtStart);
      }
    }
    // Sampler-missed fragments (v426filledsamplerfrag): the
    // generator's ringRuns clips the whole ring with clipRing
    // at a 2 mm step — per segment, n = ceil(len/2) samples
    // from the segment start — and a surviving interval flies
    // only when a sample lands inside it (the crossing
    // bisection then extends the run to the true boundaries).
    // A sub-step fragment between samples never flies, entry
    // and all, so it prices nothing here. The lattice is the
    // rect ring's (segment starts at the inset corners, CCW,
    // as offsetLoop emits for a rect outline — the same rect
    // approximation the interval lengths already carry).
    // Intervals at/above the step always contain a sample, so
    // only short fragments can drop. Island-clipped rings are
    // exempt (islandClips above): their phase was re-segmented
    // by pocketRings' island clip.
    const edges = [{ len: ew }, { len: eh }, { len: ew }, { len: eh }];
    const kept: number[] = [];
    if (islandClips || merged.length === 0) {
      kept.push(...surviving);
    } else {
      for (let ki = 0; ki < surviving.length; ki += 2) {
        const sv = surviving[ki]!, ev = surviving[ki + 1]!;
        const flies = (() => {
          let e0 = 0;
          for (const ed of edges) {
            if (ed.len > 0) {
              const n = Math.max(1, Math.ceil(ed.len / 2));
              for (let i = 0; i < n; i++) {
                const s = e0 + (i * ed.len) / n;
                if ((s >= sv - 1e-9 && s <= ev + 1e-9) ||
                    (s + rectPerim >= sv - 1e-9 && s + rectPerim <= ev + 1e-9)) {
                  return true;
                }
              }
            }
            e0 += ed.len;
          }
          return false;
        })();
        if (flies) kept.push(sv, ev);
      }
    }
    const scale = ringLen / rectPerim;
    // Zero-main multi-gap traversal order
    // (v426sameedgemultigap, composed into the interval
    // model): both ring edges near one ledge band, no
    // straddle, >= 3 live per-gap fragments and every
    // surviving run a fragment on one of the two near
    // edges — the generator flies the fragments in
    // circular order rotated to start at the second
    // fragment (the island-clip wrap; H bottom
    // along-increasing then top along-decreasing, V
    // crossHi along-increasing then crossLo
    // along-decreasing), not perimeter order from the
    // ring corner. Rapids/entry centres only: run
    // lengths, chord and clipped are unchanged.
    // Single-gap two-fragment, one-edge, multi-band and
    // straddle cells keep perimeter order. The rotation
    // runs over the sampler-kept fragments only
    // (v426filledsamplerfrag): a dropped sub-step fragment
    // flies nothing and takes no place in the order.
    let ordered = kept;
    let sameEdgeRotated = false;
    if (islands.length === 0 && kept.length >= 6 && ledgeRects.length >= 2) {
      const bandH =
        ledgeRects.every((r) => r[1] === ledgeRects[0]![1] && r[3] === ledgeRects[0]![3]) &&
        ry0 >= ledgeRects[0]![1] - toolR && ry1 <= ledgeRects[0]![3] + toolR;
      const bandV =
        !bandH &&
        ledgeRects.every((r) => r[0] === ledgeRects[0]![0] && r[2] === ledgeRects[0]![2]) &&
        rx0 >= ledgeRects[0]![0] - toolR && rx1 <= ledgeRects[0]![2] + toolR;
      if (bandH || bandV) {
        const frags: { iv: [number, number]; start: [number, number]; end: [number, number] }[] = [];
        for (let fi = 0; fi < kept.length; fi += 2) {
          const sv = kept[fi]!, ev = kept[fi + 1]!;
          frags.push({ iv: [sv, ev], start: pointAt(sv), end: pointAt(ev) });
        }
        const near = frags.map((f) =>
          bandH
            ? f.start[1] === ry0 && f.end[1] === ry0 && f.start[0] < f.end[0]
              ? "lo"
              : f.start[1] === ry1 && f.end[1] === ry1 && f.start[0] > f.end[0]
                ? "hi"
                : null
            : f.start[0] === rx1 && f.end[0] === rx1 && f.start[1] < f.end[1]
              ? "hi"
              : f.start[0] === rx0 && f.end[0] === rx0 && f.start[1] > f.end[1]
                ? "lo"
                : null,
        );
        if (
          near.every((n) => n !== null) &&
          near.includes("lo") &&
          near.includes("hi")
        ) {
          const circ = [
            ...frags
              .filter((_, i) => near[i] === (bandH ? "lo" : "hi"))
              .sort((a, b) =>
                bandH ? a.start[0] - b.start[0] : a.start[1] - b.start[1],
              ),
            ...frags
              .filter((_, i) => near[i] === (bandH ? "hi" : "lo"))
              .sort((a, b) =>
                bandH ? b.start[0] - a.start[0] : b.start[1] - a.start[1],
              ),
          ];
          ordered = [...circ.slice(1), circ[0]!].flatMap((f) => f.iv);
          sameEdgeRotated = true;
        }
      }
    }
    // Sample lattice (v426filledfirstsegphase): clipRing
    // samples each ring segment at spacing len/ceil(len/2)
    // anchored at the segment start; on the rect ring the
    // segments are the rect edges. A forward run's second
    // vertex v2 is the next lattice point after its start
    // (the crossing), and the flown flat is |end-v2| +
    // (len - firstSeg), not len + |end-start|.
    const lattice: number[] = [];
    {
      let sAcc = 0;
      for (const ed of edges) {
        if (ed.len > 0) {
          const n = Math.max(1, Math.ceil(ed.len / 2));
          const spacing = ed.len / n;
          for (let m = 0; m < n; m++) lattice.push(sAcc + m * spacing);
        }
        sAcc += ed.len;
      }
      lattice.sort((a, b) => a - b);
    }
    const firstSegOf = (sv: number, ev: number): number => {
      // Distance to the next lattice point strictly after
      // sv (periodic); a start on the lattice is a crossing
      // at the sample, firstSeg 0. Capped at the interval
      // length (tiny run: v2 is its end).
      const t = ((sv % rectPerim) + rectPerim) % rectPerim;
      let best = rectPerim;
      for (const p of lattice) {
        const d = p - t;
        if (d > 1e-9 && d < best) best = d;
        else if (Math.abs(d) <= 1e-9) return 0;
      }
      if (best === rectPerim && lattice.length > 0) {
        best = lattice[0]! + rectPerim - t;
      }
      return Math.min(best, Math.max(0, ev - sv));
    };
    // Run records in surviving order, then rotated to the
    // generator's order when the outline start corner is
    // known (see startCorner above): the wrap run flies
    // last; a closed ring's start/end move to the inset
    // corner. Chord and run lengths are order-invariant.
    type RunRec = {
      sv: number; ev: number; len: number;
      start: [number, number]; prevEnd: [number, number];
    };
    let chord = 0.0;
    let phaseExcess = 0.0;
    const whole = merged.length === 0;
    const runRecs: RunRec[] = [];
    for (let oi = 0; oi < ordered.length; oi += 2) {
      const sv = ordered[oi]!, ev = ordered[oi + 1]!;
      runRecs.push((() => {
      const start = pointAt(sv);
      const end = pointAt(ev);
      // Whole ring kept: ramp ends at the start, no chord.
      // Else forward chord only when ledge-safe (generator
      // decision); backward flat ends at the run start.
      // AABB prefilter (v426stabbingindex): a ledge box
      // clear of the chord segment's AABB expanded by the
      // threshold is farther than the threshold from the
      // segment itself; only overlapping boxes pay the
      // exact segment-rect distance. Same every-semantics
      // over the identical-deduped ledge boxes.
      const safeThr = toolR - 0.01 - 1e-9;
      const segMinX = Math.min(start[0], end[0]) - safeThr;
      const segMaxX = Math.max(start[0], end[0]) + safeThr;
      const segMinY = Math.min(start[1], end[1]) - safeThr;
      const segMaxY = Math.max(start[1], end[1]) + safeThr;
      const ledgeSafe = ledgeBoxes.every((bb) =>
        bb[2] < segMinX || bb[0] > segMaxX ||
        bb[3] < segMinY || bb[1] > segMaxY ||
        segRectDistEst(end, start, bb) >= safeThr);
      let prevEnd: [number, number];
      if (!whole && ledgeSafe) {
        const chordRun = Math.hypot(end[0] - start[0], end[1] - start[1]);
        chord += chordRun;
        // Step selection (v426filledfirstsegphase +
        // v426filledreclipphase composition): single phase
        // subtraction per forward run; v2 is the next lattice
        // point at 1 mm on an island-clipped ring
        // (pocketRings island clip before the 2 mm ledge
        // clip, which preserves those vertices; per rect
        // edge, spacing len/ceil(len/1) corner-anchored) and
        // at 2 mm on any other ring (firstSegOf). Never both.
        let firstSeg = 0;
        if (islandClips) {
          const sMod = ((sv % rectPerim) + rectPerim) % rectPerim;
          let e0 = 0;
          for (const edLen of [ew, eh, ew, eh]) {
            if (edLen > 0 && sMod >= e0 && sMod < e0 + edLen) {
              const spacing = edLen / Math.ceil(edLen / 1);
              const along = sMod - e0;
              const frac = along / spacing - Math.floor(along / spacing);
              // On the lattice: degenerate crossing segment.
              // Else next lattice point, or the corner (the
              // next edge's first lattice point) past the end.
              firstSeg = frac * spacing <= 1e-9
                ? 0
                : Math.min((Math.floor(along / spacing) + 1) * spacing, edLen) - along;
              break;
            }
            e0 += edLen;
          }
          firstSeg = Math.min(firstSeg, Math.max(0, ev - sv));
        } else {
          firstSeg = firstSegOf(sv, ev);
        }
        if (firstSeg > 0) {
          const v2 = pointAt(sv + firstSeg);
          const excess =
            firstSeg * scale + chordRun -
            Math.hypot(end[0] - v2[0], end[1] - v2[1]);
          // Triangle bound: excess in [0, firstSeg*(scale+1)];
          // clamp hostile scale/geometry, never invent.
          if (Number.isFinite(excess)) {
            phaseExcess += Math.max(
              0, Math.min(excess, firstSeg * (Math.abs(scale) + 1)),
            );
          }
        }
        prevEnd = end;
      } else {
        prevEnd = whole ? end : start;
      }
      return { sv, ev, len: (ev - sv) * scale, start, prevEnd };
      })());
    }
    if (startCorner !== null && runRecs.length > 0) {
      const s0 = startCorner.sy
        ? startCorner.sx ? ew + eh : 2 * ew + eh
        : startCorner.sx ? ew : 0;
      if (merged.length === 0) {
        const c: [number, number] = [
          startCorner.sx ? rx1 : rx0,
          startCorner.sy ? ry1 : ry0,
        ];
        runRecs[0]!.start = c;
        runRecs[0]!.prevEnd = c;
      } else if (runRecs.length > 1) {
        const norm = runRecs.map((r) => {
          const sv = ((r.sv % rectPerim) + rectPerim) % rectPerim;
          return { r, sv, ev: sv + (r.ev - r.sv) };
        });
        const wrap =
          norm.find((n) => n.sv <= s0 && s0 < n.ev) ??
          norm.find((n) => n.sv <= s0 + rectPerim && s0 + rectPerim < n.ev);
        if (sameEdgeRotated && wrap) {
          // Both rotations: the generator traverses the
          // same-edge circular order from the start corner,
          // so rotate that order cyclically (wrap run last)
          // instead of re-sorting by perimeter position.
          const wi = runRecs.indexOf(wrap.r);
          const rotated = [...runRecs.slice(wi + 1), ...runRecs.slice(0, wi + 1)];
          runRecs.length = 0;
          runRecs.push(...rotated);
        } else {
          const rest = norm
            .filter((n) => n !== wrap)
            .sort((a, b) =>
              (((a.sv - s0) % rectPerim) + rectPerim) % rectPerim -
              (((b.sv - s0) % rectPerim) + rectPerim) % rectPerim)
            .map((n) => n.r);
          runRecs.length = 0;
          runRecs.push(...rest, ...(wrap ? [wrap.r] : []));
        }
      }
    }
    const runLens = runRecs.map((r) => r.len);
    let horizWithin = 0.0;
    for (let i = 1; i < runRecs.length; i++) {
      const a = runRecs[i - 1]!.prevEnd;
      const b = runRecs[i]!.start;
      horizWithin += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    const firstStart = runRecs[0]?.start ?? null;
    const lastEnd = runRecs[runRecs.length - 1]?.prevEnd ?? null;
    return {
      runs: runLens.length,
      clipped: Math.max(0.0, ringLen - runLens.reduce((a, b) => a + b, 0)),
      along_len: base.along_len,
      chord,
      type: "closed",
      a_lo: rx0, a_hi: rx1, cross_lo: ry0, cross_hi: ry1,
      first_start: firstStart ?? [rx0, ry0],
      last_end: lastEnd ?? [rx0, ry0],
      run_lens: runLens,
      horiz_within: horizWithin,
      phase_excess: phaseExcess,
    };
  };
  // Ring inset is the generator's wall offset: overcut
  // moves rings outward (genWallOff), so a locus covered
  // at wallOff can fly at overcut (filledlocusvanish
  // control: overcut 2, flown 21.100). Island contour /
  // contour stays at wallOff; clip keep at genWallOff.
  const genWallOff = Math.max(0, genWallOffRaw);
  let rings = Math.min(202, Math.max(1, Math.ceil((Math.min(W, H) / 2.0 - genWallOff) / pitch - 1e-9)));
  // Ring count (v426ringcollapsecnt at the bull pitch,
  // v426bullfilledpitch): ceil-eps, as the slot branch — a
  // ring at d == min(W,H)/2 exactly has collapsed
  // (offsetLoop null, pocketRings stops), so floor(x)+1
  // priced a phantom ring whenever (min/2 - wallOff)/pitch
  // landed on an integer. ceil(x - 1e-9) counts exactly
  // the k with wallOff + k*pitch < min(W,H)/2 and equals
  // floor(x)+1 for every non-integer x.
  // Subset-filled collapse cap (v426partialfillcollapse,
  // fillednonrectring §4.1): the generator offsets the
  // outline bridged with exactly the notches this tool
  // fills and stops at THAT outline's collapse, inside
  // min(W,H)/2 on partial-fill forms — L-4+8 EM6.35 subset
  // collapse 5.001 flies 1 ring, the bbox march priced 7
  // (est 64.435 vs flown 12.945); chamfer10-4+8 collapse
  // 11.314 flies 4 (60.793 vs 40.129). Per-ring lengths
  // were already shape-true (pFilled - shrink*d); only
  // the count was the bbox's. The classifier's
  // loop_rings[].filled_collapse_steps_mm carries one
  // collapse per diameter boundary max(width, mouth) at
  // which a notch joins the filled set (inclusive when
  // mouth > width); the applicable step is the last whose
  // boundary 2*toolR has crossed, and its boundary must
  // equal the ledges' max boundary — a step describing a
  // different subset is not this tool's cap. Every notch
  // must be finite and crossed exactly when it is a ledge.
  // Record validation mirrors pocketLoopRings: one record
  // whose perim is this layer's, steps sorted unique,
  // finite collapse in (0, 9999); absent/hostile/
  // mismatched prices as today. A ring forms iff d < cap
  // (islandcollapse convention; cap is ceil-3dp so no
  // flown ring is eaten). Island contours are not rings
  // and stay priced below. Composition: the all-filled
  // filled_collapse_mm record (v426fillednonrectring,
  // awaiting stack) is the last step's collapse; when
  // steps are absent it caps the all-ledge case at the
  // same price, so either record alone is exact.
  {
    const allNotches = e.notches ?? [];
    const lr = e.loop_rings;
    const dia = 2 * toolR;
    const boundary = (n: PocketNotch) => Math.max(n.width_mm, n.mouth_mm);
    const crossed = (n: PocketNotch) =>
      dia > boundary(n) ||
      (dia === boundary(n) && n.mouth_mm > n.width_mm);
    let cap: number | null = null;
    if (
      Array.isArray(lr) && lr.length === 1 &&
      lr[0] !== null && typeof lr[0] === "object" &&
      typeof lr[0].perim_mm === "number" && Number.isFinite(lr[0].perim_mm) &&
      Math.abs(lr[0].perim_mm - perim) <= 0.002 &&
      allNotches.length > 0 &&
      allNotches.every((n) =>
        n !== null && typeof n === "object" &&
        Number.isFinite(n.width_mm) && Number.isFinite(n.mouth_mm) &&
        crossed(n) === ledges.includes(n))
    ) {
      const steps: unknown = lr[0].filled_collapse_steps_mm;
      if (Array.isArray(steps) && steps.length >= 1 && steps.length <= 16) {
        let valid = true;
        let prevB = -Infinity;
        let prevIncl = 1;
        let applicable: [number, number, number] | null = null;
        for (const step of steps) {
          if (
            !Array.isArray(step) || step.length !== 3 ||
            typeof step[0] !== "number" || !Number.isFinite(step[0]) ||
            step[0] < 0 || step[0] > 1e4 ||
            (step[1] !== 0 && step[1] !== 1) ||
            typeof step[2] !== "number" || !Number.isFinite(step[2]) ||
            step[2] <= 0 || step[2] >= 9999 ||
            step[0] < prevB ||
            (step[0] === prevB && step[1] >= prevIncl)
          ) { valid = false; break; }
          prevB = step[0];
          prevIncl = step[1];
          if (dia > step[0] || (dia === step[0] && step[1] === 1)) {
            applicable = step as [number, number, number];
          }
        }
        const maxLedgeB = Math.max(...ledges.map(boundary));
        if (valid && applicable && Math.abs(applicable[0] - maxLedgeB) <= 0.0015) {
          cap = applicable[2];
        }
      }
      if (cap === null && ledges.length === allNotches.length) {
        const fc: unknown =
          (lr[0] as { filled_collapse_mm?: unknown }).filled_collapse_mm;
        if (typeof fc === "number" && Number.isFinite(fc) && fc > 0 && fc < 9999) {
          cap = fc;
        }
      }
    }
    if (cap !== null) {
      const capRings = Math.max(
        0,
        Math.ceil((cap - genWallOff) / pitch - 1e-9),
      );
      rings = Math.min(rings, capRings);
    }
  }
  const ringData: FilledRing[] = [];
  for (let k = 0; k < rings; k++) {
    const d = genWallOff + k * pitch;
    ringData.push(intervalRing(d));
  }
  // Cutting length per level at true 3D ramp length
  // (v426ramphoriz): every run ramps in from entryZ (drop
  // min(stepdown, depth) — the generator's entryZ is one
  // stepdown above the level, capped at the stock top) then
  // traverses flat, so a run of length L flies hypot(L, drop)
  // + L, not 2*L. Run lengths per ring: a closed ring is one
  // run; a straddle ring's two arcs split in the rect model's
  // proportion (along + 2x the cross span outside the clip on
  // each side), scaled to the ring's surviving length; a near
  // ring's fragments are known (rec.frags, one per near edge)
  // and the remainder splits evenly over the other runs. With
  // both edges near one band there is no main run at all
  // (zero_main): the remainder is 0 in the rect model
  // (surviving is exactly the fragment sum once the side clips
  // are counted once), and off-rect the surviving length
  // scales onto the fragments in proportion so no cut length
  // vanishes with the absent main. If the fragments overrun
  // the surviving length (multi-band overlap), they scale
  // down in proportion and the other runs price 0.
  const rampDrop = Math.max(0.0, Math.min(stepdown, depth));
  let cutLenPerLevel = 0.0;
  let totalRuns = 0;
  for (let k = 0; k < ringData.length; k++) {
    const rec = ringData[k]!;
    const d = genWallOff + k * pitch;
    const ringLen = ringLenAt(d);
    const surviving = Math.max(0.0, ringLen - rec.clipped);
    let runLens: number[];
    if (rec.run_lens) {
      runLens = rec.run_lens;
    } else if (rec.runs <= 1) {
      runLens = [surviving];
    } else if (rec.type === "straddle" && rec.clip_bot !== undefined && rec.clip_top !== undefined) {
      const bot = rec.along_len + 2 * (rec.clip_bot - rec.cross_lo);
      const top = rec.along_len + 2 * (rec.cross_hi - rec.clip_top);
      runLens =
        bot > 0 && top > 0
          ? [(surviving * bot) / (bot + top), (surviving * top) / (bot + top)]
          : Array.from({ length: rec.runs }, () => surviving / rec.runs);
    } else if (rec.type === "near" && rec.frags !== undefined && rec.frags.length > 0) {
      const fragSum = rec.frags.reduce((s, f) => s + f, 0.0);
      const rest = Math.max(0, rec.runs - rec.frags.length);
      runLens = rec.zero_main
        ? rec.frags.map((f) => (f * surviving) / fragSum)
        : fragSum <= surviving
          ? [...rec.frags, ...Array.from({ length: rest }, () => (surviving - fragSum) / rest)]
          : [...rec.frags.map((f) => (f * surviving) / fragSum), ...Array.from({ length: rest }, () => 0.0)];
    } else {
      runLens = Array.from({ length: rec.runs }, () => surviving / rec.runs);
    }
    for (const len of runLens) cutLenPerLevel += Math.hypot(len, rampDrop) + len;
    cutLenPerLevel += rec.chord - (rec.phase_excess ?? 0);
    totalRuns += rec.runs;
  }
  // Island contours (see the header note): one extra
  // re-entered run per island per level — cut ramp + flat
  // here, entry plunge + retract via totalRuns below,
  // horizontals in the sequence terms below.
  // islandContourLen: perim + F*(toolR + allowance) less
  // the kink excess in window, Steiner without the fields;
  // null (vanished contour) prices no run and no start.
  const islandContours = islands.flatMap((isl) => {
    const contourLen = islandContourLen(isl, toolR + allowance);
    return contourLen === null ? [] : [{ isl, contourLen }];
  });
  const islandStarts: [number, number][] = islandContours.map(({ isl }) => [
    isl.start_mm[0] + (toolR + allowance) * isl.outward_mm[0],
    isl.start_mm[1] + (toolR + allowance) * isl.outward_mm[1],
  ]);
  for (const { contourLen } of islandContours) {
    cutLenPerLevel += Math.hypot(contourLen, rampDrop) + contourLen;
    totalRuns += 1;
  }
  // Horizontal rapids between consecutive runs, in traversal
  // order (ring 0's runs, ring 1's runs, ...).
  let totalHoriz = 0.0;
  const seq = ringData.filter((rec) => rec.runs > 0);
  for (let k = 0; k < seq.length; k++) {
    const rec = seq[k]!;
    if (rec.horiz_within !== undefined) {
      totalHoriz += rec.horiz_within;
    } else if (rec.type === "straddle") {
      totalHoriz += rec.clip!;
    } else if (rec.type === "near") {
      totalHoriz += Math.hypot(
        Math.abs(rec.gap_c! - rec.frag! / 2 - rec.a_lo),
        Math.abs(rec.edge! - rec.clip_bot!),
      );
    }
    if (k < seq.length - 1) {
      const nxt = seq[k + 1]!;
      const end = rec.last_end;
      const start = nxt.first_start;
      totalHoriz += Math.hypot(start[0] - end[0], start[1] - end[1]);
    }
  }
  // Island contours follow the runs each level: horizontal
  // rapids last run end -> first contour -> ... in order.
  if (islandStarts.length > 0 && seq.length > 0) {
    let prev = seq[seq.length - 1]!.last_end;
    for (const start of islandStarts) {
      totalHoriz += Math.hypot(start[0] - prev[0], start[1] - prev[1]);
      prev = start;
    }
  }
  // cutting: ramp (3D) + flat per run per level (above)
  const cutT = (nPasses * cutLenPerLevel) / feed;
  // entry plunges: one feed-down per run per level, exact per
  // level (the partial last step feeds less than a full stepdown)
  let plungeS = 0.0;
  for (let li = 0; li < nPasses; li++) {
    const levelDepth = Math.min((li + 1) * stepdown, depth);
    const prevDepth = li === 0 ? 0.0 : Math.min(li * stepdown, depth);
    const entryDepth = Math.min(prevDepth, Math.max(0.0, levelDepth - stepdown));
    plungeS += (gap + entryDepth) / plunge;
  }
  let total = cutT + totalRuns * plungeS;
  // rapids: per run per level a vertical retract (gap + level
  // depth) plus the horizontal rapid between consecutive runs
  let rapidS = 0.0;
  for (let li = 0; li < nPasses; li++) {
    const levelDepth = Math.min((li + 1) * stepdown, depth);
    rapidS += (gap + levelDepth) / RAPID_MM_S;
  }
  total += totalRuns * rapidS + (nPasses * totalHoriz) / RAPID_MM_S;
  // inter-level rapid: from the last item's end (the last
  // island contour's start when islands fly, else the last
  // ring's end) to the first ring's first run, once per
  // level boundary
  if (nPasses > 1 && seq.length > 0) {
    const firstStart = seq[0]!.first_start;
    const lastEnd =
      islandStarts.length > 0
        ? islandStarts[islandStarts.length - 1]!
        : seq[seq.length - 1]!.last_end;
    total += ((nPasses - 1) * Math.hypot(firstStart[0] - lastEnd[0], firstStart[1] - lastEnd[1])) / RAPID_MM_S;
  }
  return total;
}

/** First-vertex feed factor for the inter-ring straight feeds
 * (V4.23, finding-6 (b) port): consecutive traversed rings start
 * on the first vertex's bisector ray, so the feed between ring
 * starts is (k2-k1) x stepover / cos(turn/2), where turn is the
 * turn angle at the loop's first vertex. The factor is
 * 1/cos(turn/2) = 1/sin(interior/2): 1 for an arc-first loop (a
 * circle has no corners, turn 0), sqrt(2) for a 90-degree first
 * corner (rectangles, slots). The first vertex's interior angle
 * is the LAST entry of corner_angles_deg — the list is in wire
 * order and angles[i] is the vertex after segment i, so
 * angles[-1] is the vertex between the last and first segments,
 * i.e. the loop start — WHEN the loop is all lines. The
 * all-lines check is sum 2*tan((180-th)/2) == shrink: for an
 * all-line loop the shrink IS that sum; an arc contributes its
 * angle in radians to the shrink but 2*tan(45deg) = 2.0 to the
 * sum, so a loop with arcs fails the check and falls back to
 * factor 1 — its first vertex is a tangent arc junction
 * (turn ~0). An absent or implausible field (stored/hand
 * records, plausibleCornerAngles) prices factor 1.0.
 * (turn ~0). The V4 classifier does not emit corner_angles_deg
 * yet (parity: the reference manifests predate the field), so
 * the factor is 1.0 on every layer today; the function reads the
 * angles when present, so the emission lands cleanly later. */
/** Bay rect-corner start (v426baymouthconnect, bayhostcompose
 * §4.4): a bay outline (rect + semicircular bay, five 90s,
 * shrink ~7.176) fails the all-lines check above (the arc
 * contributes pi to the shrink, 2.0 to the tan sum), so the
 * factor fell back to 1 for every start. Measured on
 * pocketRings (80x80 r5, pitch 2.54, 12 gaps): a rect-corner
 * start — bbox corners AND the bay-side land corners, which
 * are not bbox corners — flies sqrt(2)*pitch connectors and
 * span (43.105 mm); the arc-start mouth corner flies pitch
 * exact (30.480) and the arc-end mouth pitch plus one
 * transition jump (36.842), so mouth starts keep 1 (sqrt(2)
 * would over-price them as much as pitch under-prices).
 * Scalar proof mirrors the bay form: five 90s, perim/bbox
 * solve r = (2(bw+bh)-perim)/(4-pi), area confirms the bay
 * axis, no notches, shrink in (6.5, 8). The bay side sign
 * is uncarried, so the rect-corner set is the union over
 * both signs (a start there is a rect corner on one sign
 * and not a vertex on the other — indistinguishable from
 * scalars, priced fail-safe); with both axes fitting, the
 * start must be a rect corner under every fit. Hostile or
 * absent start/record fields prove nothing and keep 1. */
function bayRectCornerStart(e: PlanInputLayer["est"]): boolean {
  const angles = e.corner_angles_deg;
  if (!Array.isArray(angles) || angles.length !== 5) return false;
  if (!angles.every((a) => Number.isFinite(a) && Math.abs(a - 90) <= 0.5)) return false;
  const bbox = e.bbox_mm ?? null;
  if (!plausibleBbox(bbox)) return false;
  const perim = e.perimeter_mm ?? 0;
  const area = e.area_mm2 ?? 0;
  if (!(perim > 0) || !Number.isFinite(perim) || !(area > 0) || !Number.isFinite(area)) {
    return false;
  }
  if (!Array.isArray(e.notches ?? []) || (e.notches?.length ?? 0) > 0) return false;
  const shrink = e.shrink ?? null;
  if (shrink === null || !(shrink > 6.5 && shrink < 8.0)) return false;
  const start = e.start_mm ?? null;
  if (
    !Array.isArray(start) ||
    start.length !== 2 ||
    !start.every((v) => typeof v === "number" && Number.isFinite(v))
  ) {
    return false;
  }
  const bw = bbox[2] - bbox[0];
  const bh = bbox[3] - bbox[1];
  const r = (2 * (bw + bh) - perim) / (4 - Math.PI);
  if (!(r > 0.05) || !Number.isFinite(r)) return false;
  const tol = Math.max(0.1, 0.002 * area);
  const near = (v: number, xs: number[]) => xs.some((x) => Math.abs(v - x) <= 0.01);
  const fits: boolean[] = [];
  // Bay on a horizontal side (mouth line horizontal): rect
  // corners sit at an x extreme with y at a bbox extreme or
  // a land line (bbox extreme -/+ r). Vertical side swaps.
  if (bw > 2 * r + 0.02 && bh - r > 0.02 && Math.abs(bw * (bh - r) + (Math.PI * r * r) / 2 - area) <= tol) {
    fits.push(
      near(start[0], [bbox[0], bbox[2]]) &&
        near(start[1], [bbox[1], bbox[3], bbox[1] + r, bbox[3] - r]),
    );
  }
  if (bh > 2 * r + 0.02 && bw - r > 0.02 && Math.abs(bh * (bw - r) + (Math.PI * r * r) / 2 - area) <= tol) {
    fits.push(
      near(start[1], [bbox[1], bbox[3]]) &&
        near(start[0], [bbox[0], bbox[2], bbox[0] + r, bbox[2] - r]),
    );
  }
  return fits.length > 0 && fits.every(Boolean);
}

export function ringFeedFactor(layer: PlanInputLayer): number {
  const e = layer.est;
  const angles = plausibleCornerAngles(e.corner_angles_deg) ? e.corner_angles_deg : [];
  const shrink = e.shrink ?? null;
  if (!plausibleCornerAngles(angles) || angles.length === 0 || !plausibleShrink(shrink, loopCount(layer))) return 1.0;
  let total = 0.0;
  for (const th of angles) total += 2.0 * Math.tan(((180.0 - th) / 2.0) * (Math.PI / 180));
  const first = angles[angles.length - 1]!;
  if (Math.abs(total - shrink) > 0.05) {
    return bayRectCornerStart(e) ? Math.SQRT2 : 1.0;
  }
  if (first <= 1.0 || first >= 359.0) return 1.0;
  return 1.0 / Math.sin((first / 2.0) * (Math.PI / 180));
}

/** Gaps (k2-k1) between consecutive rings the generator
 * traverses, in traversal order (V4.24 slice 5): V4's
 * generator traverses EVERY ring — there is no finding-13
 * drop in V4 (the drop was never ported: flatRetraceDroppable
 * / feedChordSafe do not exist in V4, and buildPocket walks
 * every ring in k order) — so the gaps are all 1 and their
 * sum is n-1. (V4.23's version of this function returned the
 * V3 drop pattern — gaps of 2 between kept evens — which
 * telescopes to the same sum n-1, so no number changes; the
 * pattern itself was a false model of V4's generator and is
 * removed, not preserved.) The span and the inter-ring feed
 * depend only on the ring COUNT, never on the distribution. */
export function traversedRingGaps(nRings: number, _stepover: number, _toolR: number): number[] {
  // Cap at the generator's pocketRings bound (k=201, 202
  // rings — v426ringcounthostiletool): a hostile count
  // (huge overcut) allocated a 393M-entry array here.
  const n = Math.min(202, Math.max(1, Math.trunc(nRings)));
  return Array.from({ length: n - 1 }, () => 1);
}

/** Bay gap-diagonal ring (v426baycentreoffset, bayhostcompose
 * §4.2): true flown length of one bay offset ring in the
 * d >= r regime, canonical frame — rect W x H, semicircular
 * bay radius r on the north edge, centre c from the trailing
 * (west) edge, CCW wire. The generator flies bottom + sides
 * + leading (east) north line + one join arc (sweep
 * 2pi - atan(2r/d) about the leading mouth vertex) + ONE
 * straight diagonal from the arc end to the trailing inset
 * corner (d, H-d). Pricing the diagonal as gap chord to the
 * trailing mouth line plus the trailing north line (the
 * centred chord form) over-prices every ring by a
 * centre-dependent saving — summed over an EM6.35 ring set
 * 0.396 s centred 80x80 r5, 0.153 s at cx25, 0.376 s 80x60
 * r8, 0.076 s 40x40 (census in
 * est_pocket_bay_centre.test.ts). The leading north line is
 * |c + r - (W - d)|: past the leading land it reverses and
 * is still flown, so rings form out to
 * d <= min(trailing land c - r, leading land + 2r) with
 * d < min(W, H)/2 — NOT the shorter land (leading-short
 * cx55 flies rings to d 28.575, bound 30, where a
 * shorter-land bound stops at 18.415). Measured on
 * pocketRings + envelope moves across a 960-case d >= r
 * grid (W/H/r/cx/d): formula exact, bound exact at the
 * leading+2r and min/2 edges, trailing edge forms at
 * d == land (generator tolerance ~+0.01..0.1 past it is
 * unmodelled). Returns null outside the regime / bound or
 * on hostile geometry — never an invented length.
 *
 * Stack wiring (not in base fbc6db86): bayhostcompose's
 * bayRingLen d >= r branch and bayclipmirror's classifyBay
 * chord primitive + shorter-land bound take this form once
 * bay_outer_mm [side, centreOffset, radius] supplies c in
 * canonical frame; the scalar record alone cannot (cx25 and
 * cx55 are scalar-identical, flown 79.607 vs 115.798). */
export function bayGapRingMm(
  W: number,
  H: number,
  r: number,
  c: number,
  d: number,
): number | null {
  if (![W, H, r, c, d].every((v) => Number.isFinite(v))) return null;
  if (!(W > 0) || !(H > 0) || !(r > 0) || !(d >= r)) return null;
  if (!(c - r > 0) || !(W - c - r > 0)) return null;
  if (d > c - r || d > W - c + r || !(d < Math.min(W, H) / 2)) return null;
  const hyp = Math.hypot(d, 2 * r);
  const ex = c + r - (2 * r * d) / hyp;
  const ey = H - (d * d) / hyp;
  const diagonal = Math.hypot(ex - d, ey - (H - d));
  const lines = W - 2 * d + 2 * (H - 2 * d) + Math.abs(c + r - (W - d));
  const arc = d * (2 * Math.PI - Math.atan((2 * r) / d));
  return lines + arc + diagonal;
}

/** Pocket, as generated: the cutting time is the ring length,
 * not just the MRR volume — and for a narrow slot-like pocket
 * the rings are the whole story — plus one entry plunge from
 * clearance at every level per loop and the rapids that go
 * with it, mirroring the profile estimator.
 *
 * Two cutting regimes (V3.14 follow-up, item 2):
 * - Broad pocket: the rings tile the area, so the cutting
 *   length per level is area/pitch (the MRR term, kept; pitch
 *   is the generator's floorR-capped ring pitch, not the raw
 *   stepover — estPocketPitchMm).
 * - Narrow slot-like pocket: the cutting length per level is
 *   the sum of its concentric rings, not area/pitch — priced
 *   uncapped (v426slotmrrcap): the generator traverses every
 *   ring whether or not the descriptor area tiles them, so
 *   min(mrrT, ringT) under-priced exactly where the area
 *   stopped describing the traversal (slotR at the gate,
 *   allowance-adjusted area, overcut-expanded rings).
 * (V4.24 slice 5: the broad branch is ALSO capped by the
 * full ring sum — cutT = min(mrrT, fullT) — because the
 * generator traverses every ring once per level, so the ring
 * sum is the true traversal whenever the rings do not tile
 * the area. V3's kept-ring sum is NOT applied: it prices
 * only the rings a finding-13 drop keeps, and V4's
 * generator drops none.)
 * (V4.24 slice 9, finding-6 (3): a level with no moves
 * prices nothing — when no ring fits at the wall offset
 * the whole estimate is 0, not just the cut term. See the
 * no-ring guard below.) */
/** One entry of the island model: a maximal chain starting at
 * a re-entry from clearance — its first item plus the
 * consecutive closed rings chained after it at depth. */
interface IslandEntry {
  /** First item's traversal length (mm): a ring, a run, or an
   * island contour. */
  firstLen: number;
  /** "first-ring": the ring set's first ring — it enters
   * without a ramp (feed down to prevZ) and flattens only on
   * the bottom level. "reentered": a ring after a run/gap, a
   * run, or an island contour — ramp + flat at every level. */
  firstKind: "first-ring" | "reentered";
  /** Chained closed rings after the first item: each is a
   * planar traversal (1x) plus the inter-ring feed at depth
   * (pitch x ringFeedFactor), in mm. */
  chain: number[];
  /** Forward-chord flat excess (v426discclipislandshape):
   * a vanished-contour island run whose end->second-vertex
   * chord keeps clip clearance flattens FORWARD (generator
   * kookgougeislandchord exception): flat = chord + len -
   * firstSeg instead of len, ending at the run end. The
   * excess chord - firstSeg rides here; absent = backward. */
  flatExtra?: number;
  /** Entry start = the first item's start; entry end = the
   * last item's start (every item is a closed loop or a run
   * whose backward flat ends at its start). */
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/** A child outline's filled perimeter for this tool
 * (v426fillednotchchild): the generator fills a notch with
 * width < 2*toolR and mouth <= 2*toolR before offsetting
 * (fillNarrowSlots' criterion, the pocketCuttingRings ledge
 * test), replacing the notch's orig_mm of outline with its
 * mouth_mm — so the outline actually offset has perimeter
 * perimeter_mm - sum(orig - mouth) over the ledges, and a
 * ring can form on it where the raw outline's collapse_mm is
 * at/below the wall offset (16x20 child, 4-wide slot: raw
 * collapse 3.026 <= toolR 3.175, filled collapse 8.025,
 * generator flies rough +2.546 / finish +4.444). `filled`
 * reports whether any ledge fired — the collapse skip's
 * exception. Malformed notch data (non-finite, orig < mouth)
 * is no signal and never fills; absent notches (stored
 * records) price the raw perimeter as before. The shrink is
 * unchanged by filling (a notch's corners cancel —
 * pocketNotches), so ring/contour lengths keep the record's
 * shrink against this perimeter. */
function childFilledPerim(
  child: ChildOuterRecord,
  toolR: number,
): { perim: number; filled: boolean } {
  // Consumer guard (v426nestedconsumerguard) + set guard
  // (v426recordcountexplosion): individually plausible
  // ledges only (width/mouth finite >= 0, orig finite
  // within caps and below the child perimeter, bbox
  // plausible when present — absent bbox is the old stored
  // form and stands), and the set as a whole must satisfy
  // plausibleLedgeSet (sum orig <= perimeter) or the raw
  // perimeter prices unfilled.
  const notches = Array.isArray(child.notches) ? child.notches : [];
  const ledges: PocketNotch[] = [];
  for (const n of notches) {
    if (
      !isRecord(n) ||
      !Number.isFinite(n.width_mm) || n.width_mm < 0 ||
      !Number.isFinite(n.mouth_mm) || n.mouth_mm < 0 ||
      !Number.isFinite(n.orig_mm) || n.orig_mm < 0 || n.orig_mm > 1e6 ||
      n.orig_mm < n.mouth_mm || n.orig_mm >= child.perimeter_mm ||
      (n.bbox_mm !== undefined && !plausibleRecordBox(n.bbox_mm))
    ) {
      continue;
    }
    if (n.width_mm < 2 * toolR && n.mouth_mm <= 2 * toolR) ledges.push(n);
  }
  if (ledges.length === 0 || !plausibleLedgeSet(ledges, child.perimeter_mm)) {
    return { perim: child.perimeter_mm, filled: false };
  }
  let perim = child.perimeter_mm;
  for (const n of ledges) perim -= n.orig_mm - n.mouth_mm;
  // A filled outline has positive perimeter; a notch set
  // consuming it whole is hostile, not geometry.
  if (!(perim > 0)) return { perim: child.perimeter_mm, filled: false };
  return { perim, filled: true };
}

/** Ledge-clipped runs of a filled child outline
 * (v426fillednotchrunclip, fillednotchchild §4.2): the
 * generator fills a child notch with width < 2*toolR and
 * mouth <= 2*toolR before offsetting (fillNarrowSlots), then
 * splits each filled ring into the runs whose centre path
 * stays >= toolR - 0.01 from every ledge rect (ringRuns),
 * each run re-entered from clearance, ramp + flat backward.
 * Pricing those rings closed on the filled perimeter
 * overstates the §0 child (16x20, 4-wide slot) at 5.198 s
 * against flown +2.471; on a base with the islandcollapse
 * collapse cap the same child prices 0, because the raw
 * collapse (3.026) is at/below wallOff (3.175) while the
 * filled outline's rings form as runs. The run form is
 * exact where the filled outline is its bbox rectangle
 * (filled perimeter == bbox rect perimeter): ring k is the
 * bbox inset by dK = wallOff + k*stepover, and the kept
 * intervals of its perimeter are those at distance
 * >= toolR - 0.01 from every ledge rect — per edge the
 * squared distance to a rect is piecewise quadratic with
 * breakpoints where the edge crosses the rect's x/y bounds,
 * so the blocked intervals solve in closed form. Runs keep
 * clipRing's order (perimeter order from the SW corner, a
 * run wrapping the start point merged and moved last).
 * Returns null — the caller keeps the closed-ring/cap model
 * — when no notch fills for this tool, the filled outline
 * is not the bbox rectangle, or the wall offset is
 * degenerate; malformed notch data (non-finite, orig <
 * mouth, inverted bbox) is no signal and never fills.
 * An empty list is a filled child whose rings all clip to
 * no run: it prices nothing, as the generator flies
 * nothing (tool_too_large on runs). */
function filledChildRuns(
  child: ChildOuterRecord,
  toolR: number,
  wallOff: number,
  stepover: number,
): { len: number; start: { x: number; y: number } }[] | null {
  if (!(wallOff > 0) || !(stepover > 0)) return null;
  const ledges: PocketNotch[] = [];
  let filledPerim = child.perimeter_mm;
  for (const n of Array.isArray(child.notches) ? child.notches : []) {
    if (
      !isRecord(n) ||
      !Number.isFinite(n.width_mm) ||
      !Number.isFinite(n.mouth_mm) ||
      !Number.isFinite(n.orig_mm) ||
      !n.bbox_mm ||
      !n.bbox_mm.every((v) => Number.isFinite(v)) ||
      n.bbox_mm[0] > n.bbox_mm[2] ||
      n.bbox_mm[1] > n.bbox_mm[3] ||
      n.mouth_mm < 0 ||
      n.orig_mm < n.mouth_mm
    ) {
      continue;
    }
    if (n.width_mm < 2 * toolR && n.mouth_mm <= 2 * toolR) {
      ledges.push(n);
      filledPerim -= n.orig_mm - n.mouth_mm;
    }
  }
  if (ledges.length === 0) return null;
  const [x0, y0, x1, y1] = child.bbox_mm;
  const W = x1 - x0;
  const H = y1 - y0;
  if (!(W > 0) || !(H > 0)) return null;
  if (Math.abs(filledPerim - 2 * (W + H)) > 0.05) return null;
  const t = toolR - 0.01;
  const runs: { len: number; start: { x: number; y: number } }[] = [];
  for (let k = 0; k <= 200; k++) {
    const dK = wallOff + k * stepover;
    if (dK >= Math.min(W, H) / 2) break;
    const corners: [number, number][] = [
      [x0 + dK, y0 + dK],
      [x1 - dK, y0 + dK],
      [x1 - dK, y1 - dK],
      [x0 + dK, y1 - dK],
    ];
    // Kept perimeter intervals [s0, s1] in traversal order.
    const kept: [number, number][] = [];
    let sBase = 0;
    for (let ei = 0; ei < 4; ei++) {
      const a = corners[ei]!;
      const b = corners[(ei + 1) % 4]!;
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ux = (b[0] - a[0]) / L;
      const uy = (b[1] - a[1]) / L;
      const blocked: [number, number][] = [];
      for (const n of ledges) {
        const [lx0, ly0, lx1, ly1] = n.bbox_mm;
        const cuts = [0, L];
        for (const [p, u, lo, hi] of [
          [a[0], ux, lx0, lx1],
          [a[1], uy, ly0, ly1],
        ] as const) {
          if (Math.abs(u) < 1e-12) continue;
          for (const bound of [lo, hi]) {
            const s = (bound - p) / u;
            if (s > 0 && s < L) cuts.push(s);
          }
        }
        cuts.sort((p, q) => p - q);
        for (let ci = 0; ci + 1 < cuts.length; ci++) {
          const s0 = cuts[ci]!;
          const s1 = cuts[ci + 1]!;
          if (s1 - s0 < 1e-12) continue;
          // dx(s) = px*s + qx, dy(s) = py*s + qy on this piece.
          const mid = (s0 + s1) / 2;
          const mx = a[0] + ux * mid;
          const my = a[1] + uy * mid;
          const [px, qx] =
            mx < lx0 ? [-ux, lx0 - a[0]] : mx > lx1 ? [ux, a[0] - lx1] : [0, 0];
          const [py, qy] =
            my < ly0 ? [-uy, ly0 - a[1]] : my > ly1 ? [uy, a[1] - ly1] : [0, 0];
          const A = px * px + py * py;
          const B = 2 * (px * qx + py * qy);
          const C = qx * qx + qy * qy - t * t;
          if (A < 1e-12) {
            if (C < 0) blocked.push([s0, s1]);
            continue;
          }
          const disc = B * B - 4 * A * C;
          if (disc <= 0) {
            if (A * mid * mid + B * mid + C < 0) blocked.push([s0, s1]);
            continue;
          }
          const r0 = (-B - Math.sqrt(disc)) / (2 * A);
          const r1 = (-B + Math.sqrt(disc)) / (2 * A);
          const lo = Math.max(s0, r0);
          const hi = Math.min(s1, r1);
          if (hi > lo) blocked.push([lo, hi]);
        }
      }
      blocked.sort((p, q) => p[0] - q[0]);
      let cur = 0;
      for (const [bs, be] of blocked) {
        if (bs > cur) kept.push([sBase + cur, sBase + Math.min(bs, L)]);
        cur = Math.max(cur, be);
      }
      if (cur < L) kept.push([sBase + cur, sBase + L]);
      sBase += L;
    }
    // Merge intervals contiguous across corners; a run
    // wrapping the start point merges and moves last
    // (clipRing's order).
    const merged: [number, number][] = [];
    for (const iv of kept) {
      const last = merged[merged.length - 1];
      if (last && iv[0] - last[1] <= 1e-9) last[1] = iv[1];
      else merged.push([...iv]);
    }
    if (
      merged.length > 1 &&
      merged[0]![0] <= 1e-9 &&
      sBase - merged[merged.length - 1]![1] <= 1e-9
    ) {
      const first = merged.shift()!;
      const last = merged.pop()!;
      merged.push([last[0], last[1] + (first[1] - first[0])]);
    }
    const pointAt = (s: number): { x: number; y: number } => {
      let rem = s;
      for (let ei = 0; ei < 4; ei++) {
        const a = corners[ei]!;
        const b = corners[(ei + 1) % 4]!;
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (rem <= L) {
          return {
            x: a[0] + ((b[0] - a[0]) * rem) / L,
            y: a[1] + ((b[1] - a[1]) * rem) / L,
          };
        }
        rem -= L;
      }
      return { x: corners[0]![0], y: corners[0]![1] };
    };
    for (const [s0, s1] of merged) {
      const len = s1 - s0;
      if (len <= 1e-9) continue;
      runs.push({ len, start: pointAt(s0) });
    }
  }
  return runs;
}

/** The filled outline's tangent-arc add-back at offset d
 * (v426filledtipaddback): sum (2*tan(theta/2) - theta) *
 * min(d, r) per convex arc (theta > 0) and the same term at
 * d uncapped per concave arc (theta < 0 — the arc grows
 * under inward offset, never vanishes; the signed form the
 * hairpinfilletedtip verifier defect proved owed). The
 * classifier computes the set on the spliced filled outline
 * (segments filledTipArcs), so a mouth-adjacent arc — tangent
 * raw, kinked filled — is never in it. Absent/hostile field
 * (not an array, count > 64, sweep outside (-pi, pi) \ {0},
 * radius outside (0, 1000], |delta| past the perimeter)
 * prices 0, i.e. today, never invented. Callers add it only
 * on a positive plausible-shrink linear baseline: a Steiner
 * baseline (degenerate/trimmed shrink, linear length <= 0)
 * is not the miter form the term corrects and stands
 * uncorrected (hairpintipouter §4.3). */
function filledTipDelta(
  tips: [number, number][] | undefined,
  d: number,
  perim: number,
  convexOnly = false,
): number {
  if (!Array.isArray(tips) || tips.length === 0 || tips.length > 64) return 0;
  if (!(d >= 0) || !Number.isFinite(d) || !(perim > 0) || !Number.isFinite(perim)) return 0;
  let delta = 0;
  let arcLen = 0;
  for (const entry of tips) {
    if (!Array.isArray(entry) || entry.length !== 2) return 0;
    const [theta, r] = entry;
    if (
      typeof theta !== "number" || !Number.isFinite(theta) ||
      theta === 0 || Math.abs(theta) >= Math.PI ||
      typeof r !== "number" || !Number.isFinite(r) || r <= 0 || r > 1000
    ) {
      return 0;
    }
    // A signed_shrink baseline already prices concave arcs
    // at their sweep (v426concavefilletednotch): convex-only
    // there, never the concave delta twice.
    if (convexOnly && theta < 0) continue;
    delta += (2 * Math.tan(theta / 2) - theta) * (theta > 0 ? Math.min(d, r) : d);
    arcLen += Math.abs(theta) * r;
  }
  // The arcs are part of the filled outline: their total
  // length cannot exceed its perimeter (a theta ~ pi, r ~ 1000
  // hand record is not geometry, whatever its delta reads).
  return Number.isFinite(delta) && Math.abs(delta) <= perim && arcLen <= perim
    ? delta
    : 0;
}

/**
 * A filled child's wall contour (v426filledtipaddback,
 * composed with hairpinfilletedtip/concavefilletednotch):
 * both tip fields may ride one record — tip_arcs (raw
 * outline) and filled_tip_arcs (spliced filled outline) —
 * and an arc away from the filled notch sits in both, so
 * the filled set SUPERSEDES the raw set here, never adds
 * to it (double-count guard). Absent filled set, the raw
 * consumer (childContourLength) prices as before. A valid
 * hairpin factor owns its disjoint form; a valid
 * signed_shrink baseline prices concave arcs at sweep, so
 * only the convex filled delta adds there. Steiner /
 * degenerate baselines stand uncorrected.
 */
function filledTipChildContour(
  child: ChildOuterRecord,
  toolR: number,
  filledPerim: number,
): number {
  if (child.filled_tip_arcs === undefined) {
    return childContourLength(child, toolR, filledPerim);
  }
  const factor = child.hairpin_factor;
  const dMin = child.hairpin_dmin_mm;
  const hairpinValid =
    typeof factor === "number" && Number.isFinite(factor) && Math.abs(factor) <= 100 &&
    typeof dMin === "number" && Number.isFinite(dMin) && dMin >= 0 && dMin <= 25;
  if (hairpinValid && toolR >= dMin) {
    return filledPerim - factor * toolR;
  }
  const signed = child.signed_shrink;
  const signedValid =
    !hairpinValid &&
    typeof signed === "number" && Number.isFinite(signed) &&
    signed > 0 && signed <= DEGENERATE_SHRINK_CAP;
  const shrink = signedValid ? signed : shrinkFactor(child.shrink);
  const c = filledPerim - shrink * toolR;
  if (!(c > 0) || !Number.isFinite(c)) {
    return filledPerim - 2 * Math.PI * toolR;
  }
  if (!signedValid && !plausibleShrink(child.shrink)) return c;
  return c + filledTipDelta(child.filled_tip_arcs, toolR, filledPerim, signedValid);
}

/** Filled-loop trim contour (v426filledtrimknots): the
 * piecewise-linear P(d) of the filled set this tool fills,
 * from the classifier's filled_trim_events — knots measured
 * on the filled loop, so no slot double-count (raw-outline
 * knots must never price a filled site). Picks the record
 * with the greatest min_dia_mm <= dia; its perim_mm must
 * match the consumer's filled perimeter (the set identity
 * check), and every record must be plausible (bounded
 * count, finite fields, knot d strictly increasing in
 * (0, 25], contour within [0, perim + 2.5] — a trim jump
 * can raise P(d) by at most the census +1.74 — |slope| <=
 * 10000, each segment landing on the next knot within
 * rounding). Absent / hostile / measured-linear (events [])
 * / perim mismatch returns null: the caller prices today's
 * linear/Steiner filled form byte-identical. Before the
 * first knot the linear form is exact (the first knot is
 * the first deviation); past the last, its slope
 * extrapolates, clamped to [0, perim + 2.5]. */
function filledTrimContour(
  records: FilledTrimRecord[] | undefined,
  dia: number,
  d: number,
  pFilled: number,
  shrink: number,
): number | null {
  if (!Array.isArray(records) || records.length === 0 || records.length > 16) return null;
  if (!Number.isFinite(dia) || dia <= 0 || !Number.isFinite(d) || d < 0) return null;
  let picked: FilledTrimRecord | null = null;
  for (const r of records) {
    if (
      !r || typeof r !== "object" ||
      !Number.isFinite(r.min_dia_mm) || r.min_dia_mm <= 0 || r.min_dia_mm > 1000 ||
      !plausibleRecordPerim(r.perim_mm) ||
      !Array.isArray(r.events) || r.events.length > 64
    ) return null;
    let prevD = 0;
    for (let i = 0; i < r.events.length; i++) {
      const ev = r.events[i]!;
      if (!Array.isArray(ev) || ev.length !== 3) return null;
      const [kd, kc, ks] = ev;
      if (
        !Number.isFinite(kd) || !Number.isFinite(kc) || !Number.isFinite(ks) ||
        kd <= prevD || kd > 25 || kc < 0 || kc > r.perim_mm + 2.5 ||
        Math.abs(ks) > 10000
      ) return null;
      const nxt = r.events[i + 1];
      if (nxt && Math.abs(kc + ks * (nxt[0] - kd) - nxt[1]) > 0.1 + Math.abs(ks) * 0.001) {
        return null;
      }
      prevD = kd;
    }
    if (r.min_dia_mm <= dia + 1e-9 && (!picked || r.min_dia_mm > picked.min_dia_mm)) {
      picked = r;
    }
  }
  if (!picked || picked.events.length === 0) return null;
  if (Math.abs(picked.perim_mm - pFilled) > 0.05) return null;
  const evs = picked.events;
  let contour: number;
  if (d <= evs[0]![0]) {
    contour = d === evs[0]![0] ? evs[0]![1] : pFilled - shrink * d;
  } else {
    let i = evs.length - 1;
    while (i > 0 && evs[i]![0] > d) i--;
    contour = evs[i]![1] + evs[i]![2] * (d - evs[i]![0]);
  }
  if (!Number.isFinite(contour)) return null;
  return Math.max(0, Math.min(pFilled + 2.5, contour));
}

/** True when every candidate notch on the child fills for
 * this tool — the filled-kink record's applicability guard
 * (it is computed on the all-candidate spliced outline; a
 * partial fill flies a different outline). Malformed notch
 * data never fills, so it blocks the record too. */
function childAllNotchesFill(child: ChildOuterRecord, toolR: number): boolean {
  const notches = child.notches ?? [];
  return (
    notches.length > 0 &&
    notches.every(
      (n) =>
        Number.isFinite(n.width_mm) &&
        Number.isFinite(n.mouth_mm) &&
        Number.isFinite(n.orig_mm) &&
        n.mouth_mm >= 0 &&
        n.orig_mm >= n.mouth_mm &&
        n.width_mm < 2 * toolR &&
        n.mouth_mm <= 2 * toolR,
    )
  );
}

/** A filled child's wall contour at toolR: the linear
 * filled-perimeter form, plus the kinked filled-arc delta
 * (v426filledkinkedarc) when every notch fills and the
 * shrink baseline is the plausible shrink itself; the
 * Steiner fallback stands where the linear contour is
 * non-positive, as before. */
function filledChildContour(
  child: ChildOuterRecord,
  filledPerim: number,
  toolR: number,
): number {
  const linear = filledPerim - shrinkFactor(child.shrink) * toolR;
  if (!(linear > 0) || !Number.isFinite(linear)) {
    return filledPerim - 2 * Math.PI * toolR;
  }
  if (
    plausibleShrink(child.shrink, 1) &&
    Math.abs(shrinkFactor(child.shrink) - child.shrink) <= 0.001 &&
    childAllNotchesFill(child, toolR)
  ) {
    const delta = filledKinkDelta(child, toolR, filledPerim);
    if (delta !== null && linear + delta > 0) return linear + delta;
  }
  return filledTrimContour(
    child.filled_trim_events, 2 * toolR, toolR, filledPerim,
    shrinkFactor(child.shrink),
  ) ?? filledTipChildContour(child, toolR, filledPerim);
}

/** Can a deeper sibling rescue a vanishing island child
 * (v426islandchildvanish, pocketvanishsibling §4.4)? The
 * child outline flies in the parent layer with
 * deeperFor(parent) step-overcut regions, so a deeper
 * region sharing the child's boundary pulls the k=0 ring
 * to offset min(wallOff, toolR - extent) — a circle r3
 * beside a deeper annulus flies its full 18.850 perimeter
 * ring at wallOff 3.175 where the collapse cap prices 0;
 * line-shared (rect) forms fly 0, so the caller's perim
 * bound is exact for the full-extent arc form and a phantom
 * cap otherwise (records cannot see arc share). Priced only
 * on positive evidence: siblings undefined / non-array
 * (hand/stored calls) never guard, byte-identical — the
 * pocketvanishsibling derivation (its vanishStepRescue-
 * Possible is READY, not in this tree; stack owner unifies
 * the duplicate helpers, disjoint sites, no double-count).
 * Qualifying mirrors deeperFor: same part, other layer, a
 * profile or a pocket with a strictly lower floor (both
 * known). A qualifying sibling with no plausible bbox
 * guards (cannot prove far); one touching/overlapping the
 * child bbox guards — except the child's own deeper layer
 * (bbox equal + loop_count 1 + perim/shrink match: its
 * region is the child itself, the outward march exits at
 * once, generator flies 0) and an outline profile strictly
 * containing the merged layer bbox (the part outline, not
 * a step edge at the child). */
function islandChildRescuePossible(
  layer: PlanInputLayer,
  siblings: PlanInputLayer[] | undefined,
  child: ChildRec,
  mergedBb: [number, number, number, number],
): boolean {
  if (!Array.isArray(siblings)) return false;
  const TOL = 0.01; // bbox 3 dp rounding + shared-wall slack
  const cb = child.bbox_mm;
  return siblings.some((other) => {
    if (!other || typeof other !== "object") return false;
    if (other.layer === layer.layer) return false;
    if ((other.part ?? null) !== (layer.part ?? null)) return false;
    const qualifying =
      other.operation === "profile" ||
      (other.operation === "pocket" &&
        typeof other.floor_z === "number" && Number.isFinite(other.floor_z) &&
        typeof layer.floor_z === "number" && Number.isFinite(layer.floor_z) &&
        other.floor_z < layer.floor_z);
    if (!qualifying) return false;
    const sb = other.est?.bbox_mm;
    if (!plausibleRecordBox(sb)) return true;
    // Own deeper layer exemption (identity match).
    const oe = other.est;
    const match = (a: number, b: number | undefined): boolean =>
      typeof b === "number" && Number.isFinite(b) && Math.abs(a - b) <= 0.002;
    if (
      other.operation === "pocket" &&
      oe.loop_count === 1 &&
      sb.every((v, i) => Math.abs(v - cb[i]!) <= TOL) &&
      match(child.perimeter_mm, oe.perimeter_mm) &&
      match(child.shrink, oe.shrink)
    ) {
      return false;
    }
    // Outline profile exemption.
    if (
      other.operation === "profile" &&
      sb[0] < mergedBb[0] - TOL && sb[1] < mergedBb[1] - TOL &&
      sb[2] > mergedBb[2] + TOL && sb[3] > mergedBb[3] + TOL
    ) {
      return false;
    }
    return sb[0] <= cb[2] + TOL && cb[0] <= sb[2] + TOL &&
      sb[1] <= cb[3] + TOL && cb[1] <= sb[3] + TOL;
  });
}

/** Island branch (V4.24 slice 8, V3 (B) re-derived from V4's
 * actual island layers): price an island pocket the way
 * buildPocket's unfilled branch cuts it — entries (chains of
 * consecutive closed rings, clipped runs, island contours),
 * each re-entered from clearance with a plunge + retract +
 * horizontal rapid, instead of the MRR area sweep (which
 * charges the uncut island disc and prices every ring once
 * while the generator doubles ring 0, the island contours,
 * and every re-entered run). Returns null when the guards
 * fail — the caller falls through to the slot/MRR path.
 *
 * Guards (fail safe to the MRR): single contour; bbox +
 * shrink present; island_count >= 1 with a matching `islands`
 * list, every record complete with a unit outward normal;
 * outer `start_mm` + `winding_ccw` present; every child-outer
 * record complete; CIRCULAR or exact-RECTANGULAR outer
 * (corner_angles_deg == [] with square bbox, perim ~=
 * pi*W, shrink ~= 2*pi and a start on the bbox circle —
 * v426angleshapeproof — or four 90-degree corners with
 * perim == 2(W+H), shrink == 8 and a corner start —
 * v426islandouterrect; the rectangular construction had no
 * live instance in the five jobs and fell to the MRR, est
 * 63.062 vs flown 84.665 on rect 80x60 / island R15);
 * exactly one island for a circular outer (multi-island
 * arc unions unported); a rectangular outer admits any
 * island count with no child outers, every island inside
 * the outer bbox (v426multiislandrectouter: two C10 in
 * rect 80x60 est 65.813 MRR vs flown 116.145). A
 * rectangular outer also requires every island to read
 * exact-circle or exact-rectangle by perim/bbox (its clip
 * construction); anything else fails safe to the MRR,
 * never invented.
 * BAY outer (v426bayclipmirror): rect + semicircular bay
 * proven by bay_outer_mm + five right angles + bay
 * perimeter + rect-corner start, no child outers; rings are
 * the generator's offset primitives per d_k/r regime
 * (classifyBay), chord keep-tested at d_k >= r.
 * The perim proof cannot tell a rectangle from an L (same
 * bbox, same perim for every notch size), but the record
 * proves concavity where contour_factor sits below the
 * 2*pi cap or a kink_joins_out entry exists — then the
 * rect clip is only a lower bound (its keep zone contains
 * the island's) and the caller prices max(clip, fallback):
 * census (v426ringclipconcaveveto) showed both bounds
 * underprice the flown cut and the closer one flips with
 * geometry (large outer clip -5.65 vs fallback -11.14;
 * tight outer -7.04 vs -4.96), so a plain veto to the
 * fallback loses the common case. concaveClipBound marks
 * that form; absent/hostile factor, a child outer (the
 * fallback prices no child set), or a layer area outside
 * the honest pocket-area band keeps the clip price alone.
 *
 * Rings: ring k of a circular set sits at radius R - d_k
 * (d_k = wallOff + k*pitch, pitch the generator's ring pitch below), length perim - sFactor*d_k
 * (each set's own perim/shrink). A rectangular outer's rings
 * are rectangles inset d_k — half extents (W/2 - d_k,
 * H/2 - d_k), forming iff d_k < min(W,H)/2 (the rectangle's
 * collapse, where the bbox half-width bound the circular
 * set used would overstate a wide-but-thin outer), length
 * perim - 8*d_k. A ring is CLOSED when every point clears
 * the island (the generator's islandKeep: distance to the
 * island outline >= wallOff - 0.01), EMPTY when no point
 * does, else RUNS — the kept arc (circular ring, disc
 * island, law of cosines), kept arcs against a proven-rect
 * island's exact expanded-outline keep zone
 * (v426rectislandkeepzone; a long island blocks two arcs;
 * a rect child hosting the island clips inset-rect rings,
 * v426ringclipbboxcircle),
 * or kept perimeter intervals (rectangular ring, blocked
 * intervals per edge against the island keep zone) — each
 * entered from clearance with ramp + flat BACKWARD (2x).
 * No drop set: V4 has no ring drop (slice 5) — the V3
 * drop_set must NOT be ported. No separate tail: ring 0's
 * bottom flat is folded into its entry. */
function estPocketIsland(
  layer: PlanInputLayer,
  tool: PlanTool,
  st: ToolplanSettings,
  overcutMm: number,
  allowance: number,
  siblings?: PlanInputLayer[],
): { t: number; concaveClipBound: boolean } | null {
  const e = layer.est;
  const perim = e.perimeter_mm ?? 0;
  if (perim <= 0) return null;
  if (loopCount(layer) !== 1) return null;
  const bbox = e.bbox_mm ?? null;
  const shrink = e.shrink ?? null;
  if (bbox === null || shrink === null || shrink === undefined) return null;
  const islandCount = e.island_count ?? 0;
  if (!(islandCount >= 1)) return null;
  const islands = Array.isArray(e.islands) ? e.islands : null;
  if (islands === null || islands.length !== islandCount) return null;
  const isl = islands[0]!;
  for (const rec of islands) {
    if (!plausibleIslandRecord(rec) || !islandEntryConsistent(rec)) return null;
  }
  const outerStart = e.start_mm ?? null;
  // Presence only: the value never moves the price — the
  // generator normalises every loop to CCW traversal from
  // its start vertex (v426cwccwrunorder). Absent/null keeps
  // the fallback, so stored/hand records stay byte-identical.
  const windingCcw = e.winding_ccw ?? null;
  if (!plausibleRecordPoint(outerStart) || typeof windingCcw !== "boolean") return null;
  // Circular or exact-rectangular outer (see header). The
  // rectangular admission proves the shape from the record
  // alone: four right angles, perim the bbox perimeter,
  // shrink the rectangle's 8, start on a bbox corner (the
  // ring starts are the inset corners, and the inter-ring
  // feed is the corner diagonal ringFeedFactor prices). The
  // circular admission proves it the same way
  // (v426angleshapeproof): [] alone admitted any record —
  // a rectangular record with [] priced the circular model
  // (67.849 vs the 84.865 rectangular price) — so [] now
  // also requires a square bbox, perim ~= pi*W, shrink ~=
  // 2*pi, and the start on the bbox circle. Tolerances are
  // wide against the rect/circle gaps (perim 4W vs pi*W,
  // shrink 8 vs 2*pi, corner start at R*sqrt2) so
  // hand-rounded legit records stay admitted; anything
  // impossible (NaN fields included — every comparison
  // fails) refuses to the MRR, never invented.
  const angles = plausibleCornerAngles(e.corner_angles_deg) ? e.corner_angles_deg : null;
  if (angles === null) return null;
  const outerW = bbox[2] - bbox[0];
  const outerH = bbox[3] - bbox[1];
  let rectOuter: { hw: number; hh: number; sx: number; sy: number; islRect: boolean } | null = null;
  // Per-island exact shape for the rectangular clip
  // (true = rectangle, false = circle), by record identity
  // (v426multiislandrectouter).
  const islRectByRec = new Map<object, boolean>();
  // Bay outer (v426bayclipmirror, clipringgapchord §4.3):
  // rect + one semicircular bay, proven by the classifier's
  // bay_outer_mm record [side, centreOffset, radius] plus
  // five right angles, the bay perimeter, and a rect-corner
  // start. W/H are the RECT dims (edge length / depth; the
  // bbox depth dim carries the bay radius), c the bay centre
  // in canonical frame (bay on the north edge, u along it).
  // A present-but-invalid record refuses to the MRR — never
  // reinterpreted as rect/circle. Child outers refuse too:
  // the bay set's host/clip composition with child sets is
  // unmodelled (filed §4).
  interface BayOuter {
    side: number;
    c: number;
    r: number;
    W: number;
    H: number;
    islRect: boolean;
    startCorner: number;
  }
  let bayOuter: BayOuter | null = null;
  if (e.bay_outer_mm !== undefined) {
    const rec = e.bay_outer_mm;
    if (
      !Array.isArray(rec) ||
      rec.length !== 3 ||
      !rec.every((v) => Number.isFinite(v)) ||
      !Number.isInteger(rec[0]) ||
      rec[0]! < 0 ||
      rec[0]! > 3 ||
      !(rec[2]! > 0) ||
      angles.length !== 5 ||
      !angles.every((a) => Math.abs(a - 90) <= 0.5) ||
      (e.child_outers?.length ?? 0) > 0
    ) {
      return null;
    }
    const side = rec[0]!;
    const offset = rec[1]!;
    const r = rec[2]!;
    const horiz = side === 0 || side === 2;
    const W = horiz ? outerW : outerH;
    const H = (horiz ? outerH : outerW) - r;
    const tol = Math.max(0.01, 0.001 * perim);
    if (
      !(W > 0) ||
      !(H > 0) ||
      offset - r <= 0.01 ||
      W - (offset + r) <= 0.01 ||
      Math.abs(perim - (2 * (W + H) - 2 * r + Math.PI * r)) > tol
    ) {
      return null;
    }
    // Canonical centre + start corner (see classifyBay's
    // frame): u along the bay edge, v from the opposite
    // edge to the bay edge.
    const c = side === 0 || side === 3 ? offset : W - offset;
    const [su, sv] =
      side === 0
        ? [outerStart[0] - bbox[0], outerStart[1] - bbox[1]]
        : side === 1
          ? [bbox[3] - outerStart[1], outerStart[0] - bbox[0]]
          : side === 2
            ? [bbox[2] - outerStart[0], bbox[3] - outerStart[1]]
            : [outerStart[1] - bbox[1], bbox[2] - outerStart[0]];
    const uHi = Math.abs(su - W) <= 0.01;
    const vHi = Math.abs(sv - H) <= 0.01;
    if ((!uHi && Math.abs(su) > 0.01) || (!vHi && Math.abs(sv) > 0.01)) {
      return null;
    }
    const iw = isl.bbox_mm[2] - isl.bbox_mm[0];
    const ih = isl.bbox_mm[3] - isl.bbox_mm[1];
    const shapeTol = Math.max(0.01, 0.002 * isl.perim_mm);
    const islCircle =
      Math.abs(iw - ih) <= Math.max(0.01, 0.002 * iw) && Math.abs(isl.perim_mm - Math.PI * iw) <= shapeTol;
    const islRect = iw > 0 && ih > 0 && Math.abs(isl.perim_mm - 2 * (iw + ih)) <= shapeTol;
    if (!islCircle && !islRect) return null;
    bayOuter = {
      side,
      c,
      r,
      W,
      H,
      islRect: islRect && !islCircle,
      startCorner: vHi ? (uHi ? 2 : 3) : uHi ? 1 : 0,
    };
  } else if (angles.length !== 0) {
    const tol = Math.max(0.01, 0.001 * perim);
    const cornerX = Math.min(Math.abs(outerStart[0] - bbox[0]), Math.abs(outerStart[0] - bbox[2])) <= 0.01;
    const cornerY = Math.min(Math.abs(outerStart[1] - bbox[1]), Math.abs(outerStart[1] - bbox[3])) <= 0.01;
    if (
      angles.length !== 4 ||
      !angles.every((a) => Math.abs(a - 90) <= 0.5) ||
      !(outerW > 0) ||
      !(outerH > 0) ||
      Math.abs(perim - 2 * (outerW + outerH)) > tol ||
      Math.abs(shrink - 8) > 0.05 ||
      !cornerX ||
      !cornerY
    ) {
      return null;
    }
    rectOuter = {
      hw: outerW / 2,
      hh: outerH / 2,
      sx: outerStart[0] <= (bbox[0] + bbox[2]) / 2 ? -1 : 1,
      sy: outerStart[1] <= (bbox[1] + bbox[3]) / 2 ? -1 : 1,
      islRect: false,
    };
    // Multi-island rectangular admission is bounded: no
    // child outers (a child set's circular clip is single-
    // island) and every island inside the outer bbox (its
    // host is the outer set; an island outside is a stored/
    // hand form the MRR keeps).
    if (islands.length > 1 && (e.child_outers ?? []).length > 0) return null;
    // Each island's clip needs its exact shape: circle
    // (square bbox, perim pi*width) or rectangle
    // (perim 2(w+h)).
    for (const rec of islands) {
      if (
        islands.length > 1 &&
        (rec.bbox_mm[0] < bbox[0] - 1e-9 || rec.bbox_mm[1] < bbox[1] - 1e-9 ||
          rec.bbox_mm[2] > bbox[2] + 1e-9 || rec.bbox_mm[3] > bbox[3] + 1e-9)
      ) {
        return null;
      }
      const iw = rec.bbox_mm[2] - rec.bbox_mm[0];
      const ih = rec.bbox_mm[3] - rec.bbox_mm[1];
      const shapeTol = Math.max(0.01, 0.002 * rec.perim_mm);
      const islCircle =
        Math.abs(iw - ih) <= Math.max(0.01, 0.002 * iw) && Math.abs(rec.perim_mm - Math.PI * iw) <= shapeTol;
      const islRect = iw > 0 && ih > 0 && Math.abs(rec.perim_mm - 2 * (iw + ih)) <= shapeTol;
      if (!islCircle && !islRect) return null;
      islRectByRec.set(rec, islRect && !islCircle);
    }
    // Overlapping islands refuse multi admission: intersecting
    // island loops are not a classifier form (bosses merge into
    // one loop), and the generator's nesting read of them is
    // undefined (overlap C12 pair flown 92.522 via a double
    // outer set; the union model prices 80.712, the MRR
    // 62.185 — neither is the flown form, so the fallback
    // stands). Shape-exact pairwise test; tangency admits.
    if (islands.length > 1) {
      const shape = (rec: IslandRec) => ({
        rect: islRectByRec.get(rec)!,
        cx: (rec.bbox_mm[0] + rec.bbox_mm[2]) / 2,
        cy: (rec.bbox_mm[1] + rec.bbox_mm[3]) / 2,
        r: (rec.bbox_mm[2] - rec.bbox_mm[0]) / 2,
        b: rec.bbox_mm,
      });
      for (let i = 0; i < islands.length; i++) {
        for (let j = i + 1; j < islands.length; j++) {
          const A = shape(islands[i]!);
          const B = shape(islands[j]!);
          let overlap: boolean;
          if (!A.rect && !B.rect) {
            overlap = Math.hypot(A.cx - B.cx, A.cy - B.cy) < A.r + B.r - 1e-9;
          } else if (A.rect && B.rect) {
            overlap =
              Math.min(A.b[2], B.b[2]) - Math.max(A.b[0], B.b[0]) > 1e-9 &&
              Math.min(A.b[3], B.b[3]) - Math.max(A.b[1], B.b[1]) > 1e-9;
          } else {
            const circ = A.rect ? B : A;
            const rb = (A.rect ? A : B).b;
            const qx = Math.max(rb[0], Math.min(circ.cx, rb[2]));
            const qy = Math.max(rb[1], Math.min(circ.cy, rb[3]));
            overlap = Math.hypot(circ.cx - qx, circ.cy - qy) < circ.r - 1e-9;
          }
          if (overlap) return null;
        }
      }
    }
    rectOuter.islRect = islRectByRec.get(isl) ?? false;
  } else {
    // Circular outer: single island only (header note).
    if (islands.length !== 1) return null;
    const r = outerW / 2;
    const startDist = Math.hypot(
      outerStart[0] - (bbox[0] + bbox[2]) / 2,
      outerStart[1] - (bbox[1] + bbox[3]) / 2,
    );
    if (
      !(outerW > 0) ||
      !(Math.abs(outerW - outerH) <= Math.max(0.01, 0.01 * outerW)) ||
      !(Math.abs(perim - Math.PI * outerW) <= Math.max(0.05, 0.01 * perim)) ||
      // Shrink, read through shrinkFactor: a degenerate
      // shrink already prices Steiner 2*pi (shrinkguard),
      // and a large-plausible spike shrink prices the
      // trimmed Steiner set — both are that guard's domain,
      // not this proof's. What refuses is a plausible
      // shrink in the simple-polygon band that a circle
      // cannot have (rect 8, triangle 10.392, below-2*pi
      // forms): the island model would price it as-is on
      // circular rings. Tolerance covers the legacy stored
      // form: pre-slice-6 loopShrink read a circle's 12-gon
      // per-vertex sum 6.431, current emission 2*pi (6.283).
      (shrinkFactor(shrink) < 2 * Math.PI - 0.2 ||
        (shrinkFactor(shrink) > 2 * Math.PI + 0.2 && shrinkFactor(shrink) <= 16)) ||
      !(Math.abs(startDist - r) <= Math.max(0.01, 0.01 * r))
    ) {
      return null;
    }
  }
  // Island shape proof for the circular-ring clip
  // (v426ringclipbboxcircle): the disc model below blocks
  // a ring within bboxWidth/2 + wallOff of the bbox centre
  // whatever the island's shape — a rect 30x20 island in a
  // circular R30 pocket priced 34.693 against 50.932 flown
  // (k3 closed where 4 runs fly, k4/k5 empty where runs
  // fly; thin 40x10 priced 25.948 against 65.926). An
  // exact-rectangle island — perim 2(w+h), the rect-outer
  // admission's proof — clips against its rect keep zone
  // instead. Proven concavity vetoes the proof: an
  // L island's perim also reads 2(w+h), but its
  // contour_factor sits below the 2pi cap (a rect's is
  // the cap, 6.283 emitted) and a kink join is not a
  // rect corner; either field present off-cap keeps the
  // disc. Absent fields (stored records) price the rect
  // proof as the rect-outer branch already does.
  // Circular and unproven islands keep the disc
  // byte-identical.
  const islW = isl.bbox_mm[2] - isl.bbox_mm[0];
  const islH = isl.bbox_mm[3] - isl.bbox_mm[1];
  const islShapeTol = Math.max(0.01, 0.002 * isl.perim_mm);
  const islCircleProven =
    Math.abs(islW - islH) <= Math.max(0.01, 0.002 * islW) &&
    Math.abs(isl.perim_mm - Math.PI * islW) <= islShapeTol;
  const islCf = isl.contour_factor;
  const islRectProven =
    islW > 0 &&
    islH > 0 &&
    Math.abs(isl.perim_mm - 2 * (islW + islH)) <= islShapeTol &&
    !islCircleProven &&
    !(typeof islCf === "number" && Number.isFinite(islCf) && Math.abs(islCf - 2 * Math.PI) > 0.0005) &&
    !(isl.kink_joins_out && isl.kink_joins_out.length > 0);
  const childOuters =
    e.child_outers === undefined ? []
    : Array.isArray(e.child_outers) ? e.child_outers
    : [{} as ChildRec];
  // Whole-entry guard, deliberately NOT per-child
  // (v426invalidchildperchild): this exact ring model
  // prices every set the generator flies, so excluding an
  // incomplete child record would drop its flown rings
  // unpriced; falling through to the slot/MRR path prices
  // the area instead. Unlike estFinish attribution, where
  // a non-host child still prices in the fallthrough,
  // there is no per-child fallthrough term here. A NaN /
  // non-finite child bbox is this guard's form, not a NaN
  // price (islandnotchcircularassign §4.4 residual,
  // v426nanchildbbox census on ce75833: corner/genuine/
  // straddle forms price the finite 75.398 fallback,
  // estFinish prices the contour by perimeter at 29.740
  // with the child a non-host, layout drops the record —
  // decision-pinned in nan_child_bbox.test.ts; no second
  // guard, it would duplicate this one).
  for (const c of childOuters) {
    if (!plausibleChildRecord(c)) return null;
  }
  // Area-witness shape proof (v426areawitnessproof,
  // angleshapeproof §4.1): a record falsified consistently
  // in angles/perim/shrink/start admits the wrong ring
  // model — [90x4] + rect fields on a square bbox with a
  // circle's area, [] + circle fields with a rectangle's
  // area. area_mm2 is the only witness that disagrees.
  // Legit conventions span an interval, never a point:
  // classifier area is the outer densified poly area with
  // the island NOT subtracted (rect W*H; lone circle a
  // 12-gon, 0.75*W*H, up to true pi/4*W*H hand area),
  // hand/stored area subtracts the island's true area, and
  // merged child pockets sum their outer area in (bounded
  // by their bbox areas). Absent area and area 0 (the
  // classifier's empty-poly value) carry no witness and
  // stay admitted; implausible area already reads as the
  // bbox area via guardedDescriptorLayer. The island area
  // is shape-proven from its perim/bbox like the rect
  // branch's clip proof; an unproven island widens the
  // interval by its bbox area. 1% tolerance covers hand
  // rounding against the rect/circle gap; a bbox-filling
  // island makes the conventions overlap and the witness
  // is silent (never a false refusal of a legit record).
  let witnessRefusedClipBound = false;
  const areaWitness = e.area_mm2;
  if (areaWitness !== undefined && areaWitness !== 0) {
    if (!(outerW > 0) || !(outerH > 0)) return null;
    const iw = isl.bbox_mm[2] - isl.bbox_mm[0];
    const ih = isl.bbox_mm[3] - isl.bbox_mm[1];
    const islTol = Math.max(0.01, 0.002 * isl.perim_mm);
    const islArea =
      Math.abs(iw - ih) <= Math.max(0.01, 0.002 * iw) &&
      Math.abs(isl.perim_mm - Math.PI * iw) <= islTol
        ? Math.PI * (iw / 2) ** 2
        : iw > 0 && ih > 0 && Math.abs(isl.perim_mm - 2 * (iw + ih)) <= islTol
          ? iw * ih
          : Math.max(iw, 0) * Math.max(ih, 0);
    let childArea = 0;
    for (const c of childOuters) {
      childArea +=
        Math.max(c.bbox_mm[2] - c.bbox_mm[0], 0) *
        Math.max(c.bbox_mm[3] - c.bbox_mm[1], 0);
    }
    const bboxArea = outerW * outerH;
    const outerLo = rectOuter ? bboxArea : 0.75 * bboxArea;
    const outerHi = rectOuter ? bboxArea : (Math.PI / 4) * bboxArea;
    const lo = outerLo - islArea;
    const hi = outerHi + childArea;
    if (
      !Number.isFinite(areaWitness) ||
      areaWitness < lo - Math.max(0.01 * Math.abs(lo), 0.5) ||
      areaWitness > hi + Math.max(0.01 * hi, 0.5)
    ) {
      // Composition with ringclipconcaveveto: a proven-
      // concave rect-island record's clip price is a lower
      // bound the caller maxes against the fallback; a
      // hostile area must not refuse the form outright and
      // drop the price to the invented-area fallback
      // (area 1e9 priced 8.186 vs clip 25.132). Price the
      // clip and bound it; all other forms refuse as
      // before.
      const cfW = isl.contour_factor;
      const provenNotRectW =
        (typeof cfW === "number" && Number.isFinite(cfW) && cfW > 0 && cfW < 6.2825) ||
        (Array.isArray(isl.kink_joins_out) &&
          isl.kink_joins_out.some(
            (kj) =>
              Array.isArray(kj) &&
              Number.isFinite(kj[0]) && kj[0] > 0 && kj[0] < Math.PI &&
              Number.isFinite(kj[1]) && Number.isFinite(kj[2]),
          ));
      if (!(rectOuter?.islRect && provenNotRectW && childOuters.length === 0)) {
        return null;
      }
      witnessRefusedClipBound = true;
    }
  }

  // Unproven-shape island area witness
  // (v426islandunknownshape, bigislandoverlap §4.3 /
  // areawitnessproof §4.2): a rect claim already refuses an
  // island whose shape the record does not prove (above),
  // but a circle claim admits any plausible island, and the
  // proven-shape witnesses cannot run — their discrete
  // convention points need islA, which an unproven shape
  // does not determine. islA is still bounded above by the
  // record alone: iw*ih (bbox) and perim^2/(4*pi)
  // (isoperimetric; inflated 3% because a densified-polygon
  // perim reading understates the true perim — 12-gon
  // chord/arc 0.9886, squared 0.977). No positive lower
  // bound exists (a thin diagonal band / cross spans the
  // bbox with area -> 0 at comparable perim), so islA ranges
  // over (0, islAmax] and the circle claim's legit areas —
  // classifier densified outer 0.75*W*H, true outer
  // pi/4*W*H, hand/densified/mixed outer-minus-island, plus
  // merged child outer areas bounded by child bbox areas —
  // form the continuum [0.75*W*H-islAmax,
  // pi/4*W*H+childBboxSum]. Outside it (1% tolerance) the
  // area refutes the circle claim: refuse to the
  // absent-field twin. Inside it a rect hand area with a
  // large islA is indistinguishable from a circle hand area
  // (both islA readings in (0, islAmax]) and stays admitted
  // by decision. Proven circle/rect islands are untouched
  // (their point/interval gates own them); absent area and
  // area 0 carry no witness; a hostile area reads the
  // descriptor guard's bbox area and refuses like W*H.
  if (angles.length === 0 && outerW > 0 && outerH > 0) {
    const iw = isl.bbox_mm[2] - isl.bbox_mm[0];
    const ih = isl.bbox_mm[3] - isl.bbox_mm[1];
    const shapeTol = Math.max(0.01, 0.002 * isl.perim_mm);
    const islCircle =
      Math.abs(iw - ih) <= Math.max(0.01, 0.002 * iw) && Math.abs(isl.perim_mm - Math.PI * iw) <= shapeTol;
    const islRect = iw > 0 && ih > 0 && Math.abs(isl.perim_mm - 2 * (iw + ih)) <= shapeTol;
    const area = e.area_mm2;
    if (!islCircle && !islRect && typeof area === "number" && Number.isFinite(area) && area > 0) {
      const islAmax = Math.min(iw * ih, (isl.perim_mm * isl.perim_mm) / (4 * Math.PI) * 1.03);
      const childBboxSum = childOuters.reduce(
        (s, c) => s + (c.bbox_mm[2] - c.bbox_mm[0]) * (c.bbox_mm[3] - c.bbox_mm[1]),
        0,
      );
      const lo = 0.75 * outerW * outerH - islAmax;
      const hi = (Math.PI / 4) * outerW * outerH + childBboxSum;
      if (area < lo - Math.max(0.01 * Math.abs(lo), 0.5) || area > hi + Math.max(0.01 * hi, 0.5)) {
        return null;
      }
    }
  }

  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const stepdown = Math.max(estStepdownMm(tool), 0.1);
  const stepover = Math.max(tool.stepover_mm, 0.1);
  const toolR = tool.dia_mm / 2.0;
  const gap = clearanceGapMm(layer, st);
  const depth = depthMm(layer);
  // The generator's ring pitch (pocketRings, bull-nose floor
  // coverage V4.17): stepover capped at the tool's floor
  // radius when 0 < floorR < stepover. floorR by kind, as
  // toolFloorRadiusMm derives it from profileForPlanTool:
  // flat (endmill/drill) R, bull-nose R - rc, ball-nose /
  // V-bit 0 (never capped — a zero pitch would loop). A
  // bull-nose with absent/NaN/out-of-range rc is refused
  // loud by the generator; the estimator invents no floor
  // radius for it (rc == R is a ball profile, floorR 0), so
  // stepover pricing stands. v426bullpitchisland: stepping
  // raw stepover priced a BR6.35R2.00 island pocket at the
  // flat tool's 48.969 s against 75.929 s flown.
  const rc = tool.corner_radius_mm;
  const floorR =
    tool.kind === "endmill" || tool.kind === "drill"
      ? toolR
      : tool.kind === "bull-nose" && typeof rc === "number" && Number.isFinite(rc) && rc >= 0 && rc < toolR
        ? toolR - rc
        : 0;
  const pitch = floorR > 0 && floorR < stepover ? floorR : stepover;
  const nPasses = passes(depth, stepdown);
  const fac = ringFeedFactor(layer);
  // The generator's exact wall offset (buildPocket): a
  // deliberate overcut moves the rings into the walls, plus a
  // 0.01 mm centreline nudge when overcut > 0.
  const wallOff = toolR + allowance - overcutMm - (overcutMm > 0 ? 0.01 : 0);
  // Bay rings are inward offsets; a non-positive wall
  // offset (overcut past the tool radius) has no bay form
  // measured — refuse to the MRR, never invent one.
  if (bayOuter && !(wallOff > 0)) return null;
  // A large-plausible outer shrink whose linear ring-0 length
  // is non-positive prices Steiner (trimmedShrinkFactor): the
  // set is a circle of radius bbox-width/2 (or a rectangle of
  // half extents hw/hh), so radius (min half extent) >
  // wallOff proves the ring forms.
  const sFactorOuter = trimmedShrinkFactor(
    shrink,
    perim,
    wallOff,
    (rectOuter ? Math.min(rectOuter.hw, rectOuter.hh) : (bbox[2] - bbox[0]) / 2) > wallOff,
  );
  // Trim-event piecewise ring lengths (v426trimregime-
  // piecewise): the outer loop's measured knots ride its
  // single loop_rings record; a child set's ride the child
  // record unless this tool fills its notch (the filled
  // outline is a different loop — its trim knots were
  // measured on the raw outline) or a hairpin excursion
  // prices the child contour. Absent/implausible keeps the
  // sFactor form byte-identical.
  const outerRing =
    Array.isArray(e.loop_rings) && e.loop_rings.length === 1 ? e.loop_rings[0]! : null;
  const outerEvents =
    outerRing !== null &&
    Math.abs(outerRing.perim_mm - perim) <= 0.0025 &&
    plausibleTrimEvents(outerRing.trim_events, perim)
      ? outerRing.trim_events
      : undefined;

  // Ring sets: the outer set plus one per child outer. A set's
  // centre/radius come from its bbox (a circle's bbox is its
  // diameter square). The island belongs to the smallest set
  // containing it (pocketGeometry's parent rule — an island
  // inside a child pocket belongs to the child set, never to
  // the outer set).
  interface RingSet {
    cx: number;
    cy: number;
    r: number;
    perim: number;
    ringLenAt: (d: number) => number;
    startDir: { x: number; y: number };
    islands: typeof isl[];
    /** Child sets only (v426islandcollapse): the record's
     * collapse_mm when finite — a ring at offset dK forms
     * only while dK < collapseMm; for a filled child the
     * filled-collapse cap below stands in for it
     * (v426filledcollapsecap). Absent (the outer set, a
     * stored child record, a non-finite value) keeps the
     * bbox-radius bound alone, never invented. */
    collapseMm?: number;
    /** Filled child sets only (v426filledtrimknots): the
     * child's filled_trim_events + raw shrink, so ring
     * lengths price the filled contour P(dK) instead of
     * perim - sFactor*dK. Absent keeps the linear form. */
    filledTrim?: { records: FilledTrimRecord[]; dia: number; shrink: number };
    /** Rect child sets only (v426islandchildshape): the
     * start corner and its inward signs. A rectangular
     * child's ring k starts at the offset corner (corner +
     * dK inward on each axis — the offset lines' intersection,
     * where the generator's ring actually starts), not on the
     * bbox circle, and chained rings connect corner-to-corner
     * over sqrt(2)*stepover. Absent keeps the circle model. */
    rectCorner?: { x: number; y: number; sx: number; sy: number };
    /** Rect child sets only (v426ringclipbboxcircle): half
     * extents + start-corner signs, so a rect child HOSTING
     * the island clips its inset-rectangle rings (the
     * classifyRect form) instead of the bbox circle the
     * disc classify read — rect child 40x30 / rect island
     * 30x10 priced the set empty at 77.253 against 92.406
     * flown. Non-host sets never read it. */
    rectRing?: { hw: number; hh: number; sx: number; sy: number };
    /** Rectangular outer set only (v426islandouterrect):
     * half extents + start-corner signs. Rings are inset
     * rectangles forming iff dK < min(hw, hh). */
    rect?: { hw: number; hh: number; sx: number; sy: number };
    /** Filled child sets only (v426filledtipaddback): the
     * filled outline's tangent arcs, carried only while the
     * set's factor is the record's plausible shrink (not the
     * trimmed Steiner fallback) and no hairpin factor owns
     * the form. Closed ring lengths add the add-back at dK;
     * clipped runs keep the circle model (filed bound). */
    filledTipArcs?: [number, number][];
    /** Bay outer set only (v426bayclipmirror): the bay
     * record in canonical frame; rings are the generator's
     * offset primitives (classifyBay), not inset rects. */
    bay?: BayOuter;
    /** The set's bbox (host containment): a rectangle's is
     * its outline bbox, not the r-square. */
    setBbox: [number, number, number, number];
    /** Child sets only (v426islanddiscassign, extending
     * v426islandnotchcircularassign): the child outline is
     * proven circular — square bbox and perimeter = pi*w
     * within 0.05 (a square rect child's perimeter 4w is
     * far outside the band). A proven circle contains the
     * island by its circle, not its bbox; anything else
     * keeps bbox containment. */
    circular?: boolean;
    /** The island clips this set's rings
     * (v426islanddiscassign): the host set always, plus a
     * non-host set the island straddles — its part inside
     * that set clips the rings in a stepped form, though
     * the contour rides only with the host. */
    clip?: boolean;
    /** Straddled non-host sets only (cohort F composition):
     * islands clipping this set's rings without hosting
     * here — classifyRect reads them, the contour loop
     * (set.islands) does not. */
    clipIslands?: typeof isl[];
    /** Child sets only (v426fillednotchrunclip): the
     * ledge-clipped runs of a filled child outline, priced
     * as re-entered entries instead of closed rings — the
     * collapse cap does not apply, the filled rings form.
     * Null/absent keeps the ring model. A set hosting the
     * island keeps the ring model too (its runs would also
     * clip against the island, unmodelled — filed). */
    filledRuns?: { len: number; start: { x: number; y: number } }[] | null;
    /** Filleted-tip add-back records (v426hairpintipouter):
     * the set outline's convex tangent arcs, priced only
     * while sFactor is the raw plausible shrink (tipRaw) —
     * a trimmed/Steiner factor is not the baseline the
     * add-back corrects. */
    tipArcs?: [number, number][];
    tipRaw?: boolean;
    /** Measured trim knots price ringLenAt (tip add-back
     * would double-count the arc vanish in P(d)). */
    trimmed?: boolean;
    /** Filled child sets only (v426filledkinkedarc): the
     * child's kinked filled-arc record, attached only when
     * every notch fills and the sFactor is the plausible
     * shrink itself — closed ring lengths price the
     * whole-contour delta; clipped runs keep the circle
     * model (allocation modelled, not located). */
    filledKink?: ChildOuterRecord;
    /** Child sets only (v426islandchildvanish): the child
     * vanishes at wallOff (collapse cap or bbox radius) but
     * a deeper sibling may rescue its k=0 ring — price one
     * bound entry at the offset-0 perimeter instead of the
     * capped zero. Absent keeps today's pricing. */
    rescueBound?: { len: number; start: { x: number; y: number } };
  }
  const bboxArea = (b: [number, number, number, number]) => (b[2] - b[0]) * (b[3] - b[1]);
  const contains = (outer: [number, number, number, number], inner: [number, number, number, number]) =>
    outer[0] <= inner[0] + 1e-9 && outer[1] <= inner[1] + 1e-9 && outer[2] >= inner[2] - 1e-9 && outer[3] >= inner[3] - 1e-9;
  const sets: RingSet[] = [];
  const outerCx = (bbox[0] + bbox[2]) / 2;
  const outerCy = (bbox[1] + bbox[3]) / 2;
  const outerR = (bbox[2] - bbox[0]) / 2;
  const outerDirLen = Math.hypot(outerStart[0] - outerCx, outerStart[1] - outerCy);
  if (outerDirLen <= 1e-9) return null;
  sets.push({
    cx: outerCx,
    cy: outerCy,
    r: outerR,
    perim,
    ringLenAt: (d) =>
      outerEvents !== undefined
        ? trimContourLen(perim, shrink, d, outerEvents)
        : perim - sFactorOuter * d,
    startDir: { x: (outerStart[0] - outerCx) / outerDirLen, y: (outerStart[1] - outerCy) / outerDirLen },
    islands: [],
    ...(rectOuter ? { rect: rectOuter } : {}),
    ...(bayOuter ? { bay: bayOuter } : {}),
    setBbox: bbox,
    ...(e.tip_arcs !== undefined ? { tipArcs: e.tip_arcs } : {}),
    tipRaw: plausibleShrink(shrink) && sFactorOuter === shrink,
    trimmed: outerEvents !== undefined,
  });
  for (const c of childOuters) {
    const ccx = (c.bbox_mm[0] + c.bbox_mm[2]) / 2;
    const ccy = (c.bbox_mm[1] + c.bbox_mm[3]) / 2;
    const cr = (c.bbox_mm[2] - c.bbox_mm[0]) / 2;
    const dirLen = Math.hypot(c.start_mm[0] - ccx, c.start_mm[1] - ccy);
    if (dirLen <= 1e-9) return null;
    // Rect child (v426islandchildshape, islandcollapse
    // §4.6): ring lengths are already shape-true (perim -
    // shrink*dK, shrink 8 exact for a rect), but the circle
    // model starts each ring on the bbox circle and connects
    // chained rings over one stepover, while the generator
    // starts a rect child's rings at the offset corner and
    // connects corner-to-corner (sqrt(2)*stepover) — rect
    // 20x20 est incr 6.747 vs flown 6.863, the gap split
    // between connectors (0.070) and the entry rapid
    // (0.046); a circle child is exact (5.382 = flown). The
    // rect form is provable from stored fields alone —
    // start_mm at a bbox corner (the classifier's first
    // vertex), perimeter 2(w+h), shrink 8, all rounded to
    // 3 dp by the classifier, hence the 0.01 tolerances.
    // Anything else (circle, rounded rect, polygon, hand/
    // bogus record) keeps the circle model byte-identical.
    const cw = c.bbox_mm[2] - c.bbox_mm[0];
    const ch = c.bbox_mm[3] - c.bbox_mm[1];
    const atCornerX =
      Math.abs(c.start_mm[0] - c.bbox_mm[0]) <= 0.01 ||
      Math.abs(c.start_mm[0] - c.bbox_mm[2]) <= 0.01;
    const atCornerY =
      Math.abs(c.start_mm[1] - c.bbox_mm[1]) <= 0.01 ||
      Math.abs(c.start_mm[1] - c.bbox_mm[3]) <= 0.01;
    const isRectChild =
      cw > 0 &&
      ch > 0 &&
      atCornerX &&
      atCornerY &&
      Math.abs(c.perimeter_mm - 2 * (cw + ch)) <= 0.01 &&
      Math.abs(c.shrink - 8) <= 0.01;
    sets.push({
      cx: ccx,
      cy: ccy,
      r: cr,
      // The filled outline's perimeter when this tool fills a
      // child notch (v426fillednotchchild) — the outline the
      // generator offsets; raw perimeter otherwise.
      perim: childFilledPerim(c, toolR).perim,
      // Same trimmed-spike fallback as the outer set: the
      // child circle's radius proves its ring forms.
      ringLenAt: (() => {
        const filledPerim = childFilledPerim(c, toolR);
        const sF = trimmedShrinkFactor(c.shrink, filledPerim.perim, wallOff, cr > wallOff);
        const events =
          !filledPerim.filled &&
          c.hairpin_factor === undefined &&
          plausibleTrimEvents(c.trim_events, c.perimeter_mm)
            ? c.trim_events
            : undefined;
        return (d: number) =>
          events !== undefined
            ? trimContourLen(c.perimeter_mm, c.shrink, d, events)
            : filledPerim.perim - sF * d;
      })(),
      // Filled tangent arcs (v426filledtipaddback): only a
      // filled child on its plausible shrink baseline (the
      // trimmed Steiner factor is not corrected), and never
      // beside a valid hairpin factor (disjoint forms).
      ...(childFilledPerim(c, toolR).filled &&
      plausibleShrink(c.shrink) &&
      trimmedShrinkFactor(c.shrink, childFilledPerim(c, toolR).perim, wallOff, cr > wallOff) ===
        shrinkFactor(c.shrink) &&
      !(
        typeof c.hairpin_factor === "number" &&
        Number.isFinite(c.hairpin_factor) &&
        Math.abs(c.hairpin_factor) <= 100 &&
        typeof c.hairpin_dmin_mm === "number" &&
        Number.isFinite(c.hairpin_dmin_mm) &&
        c.hairpin_dmin_mm >= 0 &&
        c.hairpin_dmin_mm <= 25
      ) &&
      c.filled_tip_arcs !== undefined
        ? { filledTipArcs: c.filled_tip_arcs }
        : {}),
      startDir: { x: (c.start_mm[0] - ccx) / dirLen, y: (c.start_mm[1] - ccy) / dirLen },
      islands: [],
      circular:
        cw > 0 &&
        Math.abs(cw - ch) <= 0.01 &&
        Math.abs(c.perimeter_mm - Math.PI * cw) <= 0.05,
      // Raw collapse bound (v426islandcollapse), except a
      // filled notch (v426fillednotchchild): the filled
      // outline forms where the raw collapse vanishes.
      // outline forms where the raw collapse vanishes. The
      // filled march still stops at the FILLED collapse
      // (v426filledcollapsecap, filledtipaddback §4.4): the
      // set radius is the bbox half-WIDTH, so a wide-but-
      // thin filled child priced rings deep past where the
      // filled offset vanishes (40x12 + notch flies 2 rings,
      // priced 7). The filled collapse is at most
      // min(cw,ch)/2 + 0.026 — offsetLoop's tolerance past
      // the bbox half-min (a filled rect's collapse record
      // is min/2 + 0.0251 ceil-3dp; a 500-shape census found
      // no collapse past the margin, and the margin keeps
      // the flown sliver ring at excess <= 0.025 that a
      // strict min/2 cap would drop). The cap replaces the
      // omitted raw cap only where that cap would have read
      // a real record — collapse_mm finite in [0, 9999);
      // absent/hostile/9999 records keep the bbox march,
      // never invented. Tall/square children: cap >= cw/2,
      // the radius bound breaks first, byte-identical.
      ...(Number.isFinite(c.collapse_mm) &&
      (!childFilledPerim(c, toolR).filled ||
        ((c.collapse_mm as number) >= 0 && (c.collapse_mm as number) < 9999))
        ? {
            collapseMm: childFilledPerim(c, toolR).filled
              ? Math.min(cw, ch) / 2 + 0.026
              : (c.collapse_mm as number),
          }
        : {}),
      ...(childFilledPerim(c, toolR).filled && c.filled_trim_events
        ? {
            filledTrim: {
              records: c.filled_trim_events,
              dia: 2 * toolR,
              shrink: shrinkFactor(c.shrink),
            },
          }
        : {}),
      setBbox: [ccx - cr, ccy - cr, ccx + cr, ccy + cr],
      ...(c.tip_arcs !== undefined ? { tipArcs: c.tip_arcs } : {}),
      trimmed:
        !childFilledPerim(c, toolR).filled &&
        c.hairpin_factor === undefined &&
        plausibleTrimEvents(c.trim_events, c.perimeter_mm),
      tipRaw:
        plausibleShrink(c.shrink) &&
        trimmedShrinkFactor(c.shrink, childFilledPerim(c, toolR).perim, wallOff, cr > wallOff) ===
          c.shrink &&
        !childFilledPerim(c, toolR).filled,
      ...(isRectChild
        ? {
            rectCorner: {
              x: c.start_mm[0],
              y: c.start_mm[1],
              sx: c.start_mm[0] < ccx ? 1 : -1,
              sy: c.start_mm[1] < ccy ? 1 : -1,
            },
            rectRing: {
              hw: cw / 2,
              hh: ch / 2,
              sx: c.start_mm[0] < ccx ? -1 : 1,
              sy: c.start_mm[1] < ccy ? -1 : 1,
            },
          }
        : {}),
      filledRuns: filledChildRuns(c, toolR, wallOff, stepover),
      ...(childAllNotchesFill(c, toolR) &&
      plausibleShrink(c.shrink, 1) &&
      Math.abs(
        trimmedShrinkFactor(c.shrink, childFilledPerim(c, toolR).perim, wallOff, cr > wallOff) -
          c.shrink,
      ) <= 0.001
        ? { filledKink: c }
        : {}),
      // Vanishing child beside a deeper sibling
      // (v426islandchildvanish): no ring forms at wallOff
      // (collapse cap at/below it, or the bbox radius bound
      // — a stored circle without collapse_mm) and no filled
      // runs form either, but the step overcut may rescue
      // the k=0 ring (islandChildRescuePossible). Bound
      // entry at the raw perimeter, the child's own start.
      ...(!filledChildRuns(c, toolR, wallOff, stepover) &&
      ((c.collapse_mm !== undefined && Number.isFinite(c.collapse_mm) &&
        !childFilledPerim(c, toolR).filled && c.collapse_mm <= wallOff + 1e-9) ||
        cr <= wallOff) &&
      islandChildRescuePossible(layer, siblings, c, bbox)
        ? { rescueBound: { len: c.perimeter_mm, start: { x: c.start_mm[0], y: c.start_mm[1] } } }
        : {}),
    });
  }
  // Assign the island to its smallest containing set. A
  // proven-circular child contains by its CIRCLE, not its
  // bbox (v426islandnotchcircularassign): an island in the
  // bbox corner outside the circle belongs to the outer
  // set — pocketGeometry's point-in-loop parent rule — and
  // bbox-hosting it on the child leaves the outer rings
  // unclipped. The island's extent from the child centre
  // is shape-true where the record proves the shape
  // (v426islanddiscassign): a proven-rectangle island
  // (perimeter 2(w+h), the rect-outer admission's proof)
  // reaches its farthest CORNER — a square rect island's
  // corners reach the half-diagonal, so a corner-
  // straddling rect island whose disc (centre + max bbox
  // half-extent) passes still pokes out of the child
  // circle and hosts outer. Anything else keeps the disc
  // extent (centre + max half-extent). The 0.01 is the
  // generator's islandKeep tolerance, absorbing 3dp
  // record rounding at internal tangency. Non-circular
  // children and the outer set keep bbox containment
  // exactly as today. The classifier cannot emit these
  // single-island forms (a child_outer needs a host island
  // containing the child centre; a second island makes
  // the branch refuse) — stored/hand records only.
  // Every island to its smallest containing set, in record
  // order (the contour order); an island no set contains
  // refuses the branch whole. Multi-island rectangular
  // admission above already proved outer containment with
  // no child sets, so those all host on the outer set.
  const overlaps = (a: [number, number, number, number], b: [number, number, number, number]) =>
    a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
  for (const rec of islands) {
    const islCx = (rec.bbox_mm[0] + rec.bbox_mm[2]) / 2;
    const islCy = (rec.bbox_mm[1] + rec.bbox_mm[3]) / 2;
    const islW = rec.bbox_mm[2] - rec.bbox_mm[0];
    const islH = rec.bbox_mm[3] - rec.bbox_mm[1];
    const islRectProven =
      islW > 0 &&
      islH > 0 &&
      Math.abs(rec.perim_mm - 2 * (islW + islH)) <= Math.max(0.01, 0.002 * rec.perim_mm);
    const islExtentFrom = (cx: number, cy: number): number =>
      islRectProven
        ? Math.max(
            Math.hypot(rec.bbox_mm[0] - cx, rec.bbox_mm[1] - cy),
            Math.hypot(rec.bbox_mm[0] - cx, rec.bbox_mm[3] - cy),
            Math.hypot(rec.bbox_mm[2] - cx, rec.bbox_mm[1] - cy),
            Math.hypot(rec.bbox_mm[2] - cx, rec.bbox_mm[3] - cy),
          )
        : Math.hypot(islCx - cx, islCy - cy) + Math.max(islW, islH) / 2;
    let host: RingSet | null = null;
    let hostArea = Infinity;
    for (const s of sets) {
      const b = s.setBbox;
      const contained = s.circular
        ? islExtentFrom(s.cx, s.cy) <= s.r + 0.01
        : contains(b, rec.bbox_mm);
      if (contained && bboxArea(b) < hostArea) {
        host = s;
        hostArea = bboxArea(b);
      }
    }
    if (host === null) return null;
    host.islands.push(rec);
    host.clip = true;
    // A non-host set the island STRADDLES clips its rings by
    // the island part inside it (v426islanddiscassign): the
    // straddle hosts outer, but the child rings fly clipped
    // in a stepped form, not unclipped through the island.
    // The contour still rides only with the host. No clip
    // where the island is wholly inside the set, where the
    // set is wholly inside the island, or where the discs
    // are disjoint. Rect sets read the same three conditions
    // off the bboxes; circular sets off the discs.
    for (const s of sets) {
      if (s === host) continue;
      if (s.rect || s.rectCorner) {
        if (
          overlaps(s.setBbox, rec.bbox_mm) &&
          !contains(s.setBbox, rec.bbox_mm) &&
          !contains(rec.bbox_mm, s.setBbox)
        ) {
          s.clip = true;
          (s.clipIslands ??= []).push(rec);
        }
        continue;
      }
      const d = Math.hypot(islCx - s.cx, islCy - s.cy);
      if (
        d < s.r + islW / 2 &&
        d + s.r > islW / 2 &&
        islExtentFrom(s.cx, s.cy) > s.r + 0.01
      ) {
        s.clip = true;
      }
    }
  }

  // Classify one ring against one island: CLOSED when every
  // point clears the island, EMPTY when no point does, else
  // RUNS (the kept arcs). t is the keep threshold (island
  // radius + wallOff, less the generator's 0.01 tolerance).
  const islandCx = (isl.bbox_mm[0] + isl.bbox_mm[2]) / 2;
  const islandCy = (isl.bbox_mm[1] + isl.bbox_mm[3]) / 2;
  const islandR = (isl.bbox_mm[2] - isl.bbox_mm[0]) / 2;
  const t = islandR + wallOff - 0.01;
  // Proven-rectangle island (v426rectislandkeepzone): perim
  // == 2(w+h) within the rect-outer admission's tolerance.
  // Its keep zone against a circular ring is the outline
  // expanded by g = wallOff - 0.01 (rounded corners), not
  // the disc of radius bbox half-width + g the classify
  // model below prices: the disc under-clips the corners
  // (8x8 island offset in an R40 pocket est 89.893 vs flown
  // 94.880; a 40x8 island's disc, radius 20 + g, empties
  // rings the generator flies as two runs, est 55.703 vs
  // flown 96.813; a tall 8x40 island's disc, radius 4 + g,
  // keeps arcs through its ends, est 75.372 vs flown
  // 97.446). Anything else (circle, bogus perim proving
  // neither shape) keeps the disc byte-identical.
  // Proof strengthened at cohort F stack union
  // (v426ringclipbboxcircle): circle / off-cap
  // contour_factor / kink joins veto the rect proof
  // (an L island's perim also reads 2(w+h)).
  const rectIslProven = islRectProven;
  type RingClass =
    | { kind: "closed" }
    | { kind: "empty" }
    | { kind: "runs"; runs: { len: number; start: { x: number; y: number }; end?: { x: number; y: number }; flatExtra?: number }[] };
  // Island outline keep zone (v426discclipislandshape): the
  // classifier-emitted clip_outline as a polygon (arcs
  // sampled to <= 0.005 mm sagitta), or null — absent /
  // malformed / perim-or-bbox-disagreeing outlines keep the
  // disc model byte-identically, never invented geometry.
  const clipPoly: { x: number; y: number }[] | null = (() => {
    const recs = isl.clip_outline;
    if (!Array.isArray(recs) || recs.length === 0 || recs.length > 64) return null;
    const fin = (...vs: number[]) =>
      vs.every((v) => typeof v === "number" && Number.isFinite(v));
    const pts: { x: number; y: number }[] = [];
    const push = (x: number, y: number) => {
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(x - last.x, y - last.y) > 1e-9) pts.push({ x, y });
    };
    for (const r of recs) {
      if (!Array.isArray(r)) return null;
      if (r[0] === "L") {
        if (r.length !== 5 || !fin(r[1], r[2], r[3], r[4])) return null;
        push(r[1], r[2]);
        push(r[3], r[4]);
      } else if (r[0] === "A") {
        if (r.length !== 6 || !fin(r[1], r[2], r[3], r[4], r[5]) || r[3] <= 0) return null;
        const a0 = (r[4] * Math.PI) / 180;
        let span = ((r[5] - r[4]) * Math.PI) / 180;
        span = ((span % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
        const step = 2 * Math.acos(Math.max(-1, 1 - 0.005 / r[3]));
        const n = Math.min(256, Math.max(2, Math.ceil(span / Math.max(step, 1e-6))));
        for (let i = 0; i <= n; i++) {
          const a = a0 + (span * i) / n;
          push(r[1] + r[3] * Math.cos(a), r[2] + r[3] * Math.sin(a));
        }
      } else if (r[0] === "P") {
        const vs = r.slice(1) as number[];
        // Bound before the fin(...vs) spread: an oversized
        // hostile P tuple must fall back to the disc model,
        // not overflow the call stack ahead of the pts cap.
        if (vs.length < 6 || vs.length > 1024 || vs.length % 2 !== 0 || !fin(...vs)) return null;
        for (let i = 0; i + 1 < vs.length; i += 2) push(vs[i]!, vs[i + 1]!);
      } else {
        return null;
      }
      if (pts.length > 512) return null;
    }
    if (pts.length > 1) {
      const f = pts[0]!;
      const l = pts[pts.length - 1]!;
      if (Math.hypot(f.x - l.x, f.y - l.y) <= 0.02) pts.pop();
    }
    if (pts.length < 3) return null;
    let per = 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      per += Math.hypot(b.x - a.x, b.y - a.y);
      x0 = Math.min(x0, a.x); y0 = Math.min(y0, a.y);
      x1 = Math.max(x1, a.x); y1 = Math.max(y1, a.y);
    }
    const bb = isl.bbox_mm;
    if (
      Math.abs(x0 - bb[0]) > 0.02 || Math.abs(y0 - bb[1]) > 0.02 ||
      Math.abs(x1 - bb[2]) > 0.02 || Math.abs(y1 - bb[3]) > 0.02 ||
      Math.abs(per - isl.perim_mm) > Math.max(0.1, 0.01 * isl.perim_mm)
    ) {
      return null;
    }
    return pts;
  })();
  // Kept arcs of a circular ring against the outline keep
  // zone: candidate angles where the ring crosses the zone
  // boundary (edge offset lines, vertex circles of radius
  // |g|; edge crossings when g <= 0), midpoint islandKeep
  // test (outside polygon and >= g from every edge).
  const classifyOutline = (
    set: RingSet,
    rK: number,
  ):
    | { kind: "closed" }
    | { kind: "empty" }
    | {
        kind: "runs";
        runs: {
          len: number;
          start: { x: number; y: number };
          end: { x: number; y: number };
          flatExtra: number;
        }[];
      } => {
    const poly = clipPoly!;
    const g = wallOff - 0.01;
    const cand: number[] = [0];
    const addAngle = (a: number) =>
      cand.push(((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI));
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const el = Math.hypot(ex, ey);
      if (el <= 1e-12) continue;
      const nx = -ey / el;
      const ny = ex / el;
      for (const d of g > 0 ? [g, -g] : [0]) {
        const rhs = d + (a.x - set.cx) * nx + (a.y - set.cy) * ny;
        if (Math.abs(rhs) > rK) continue;
        const base = Math.atan2(ny, nx);
        const off = Math.acos(Math.max(-1, Math.min(1, rhs / rK)));
        for (const th of [base + off, base - off]) {
          const px = set.cx + rK * Math.cos(th);
          const py = set.cy + rK * Math.sin(th);
          const s = ((px - a.x) * ex + (py - a.y) * ey) / el;
          if (s >= -1e-9 && s <= el + 1e-9) addAngle(th);
        }
      }
      if (g > 0) {
        const dx = a.x - set.cx;
        const dy = a.y - set.cy;
        const dc = Math.hypot(dx, dy);
        if (dc > 1e-12 && Math.abs(rK - g) <= dc && dc <= rK + g) {
          const cosA = Math.max(
            -1,
            Math.min(1, (rK * rK + dc * dc - g * g) / (2 * rK * dc)),
          );
          const phi = Math.atan2(dy, dx);
          const alpha = Math.acos(cosA);
          addAngle(phi + alpha);
          addAngle(phi - alpha);
        }
      }
    }
    cand.sort((m, n) => m - n);
    const keptAt = (th: number): boolean => {
      const px = set.cx + rK * Math.cos(th);
      const py = set.cy + rK * Math.sin(th);
      let inside = false;
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i]!;
        const b = poly[(i + 1) % poly.length]!;
        if (
          a.y > py !== b.y > py &&
          px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x
        ) {
          inside = !inside;
        }
        if (g > 0) {
          const ex = b.x - a.x;
          const ey = b.y - a.y;
          const el2 = ex * ex + ey * ey;
          const s =
            el2 > 0
              ? Math.max(0, Math.min(1, ((px - a.x) * ex + (py - a.y) * ey) / el2))
              : 0;
          if (Math.hypot(px - (a.x + s * ex), py - (a.y + s * ey)) < g - 1e-9) {
            return false;
          }
        }
      }
      return !inside;
    };
    const intervals: [number, number][] = [];
    for (let i = 0; i < cand.length; i++) {
      const s0 = cand[i]!;
      const s1 = i + 1 < cand.length ? cand[i + 1]! : cand[0]! + 2 * Math.PI;
      if (s1 - s0 <= 1e-12) continue;
      if (keptAt((s0 + s1) / 2)) intervals.push([s0, s1]);
    }
    if (!intervals.length) return { kind: "empty" };
    const merged: [number, number][] = [];
    for (const iv of intervals) {
      const last = merged[merged.length - 1];
      if (last && iv[0] - last[1] <= 1e-12) last[1] = iv[1];
      else merged.push([iv[0], iv[1]]);
    }
    if (
      merged.length > 1 &&
      merged[0]![0] <= 1e-12 &&
      merged[merged.length - 1]![1] >= 2 * Math.PI - 1e-12
    ) {
      const first = merged.shift()!;
      merged[merged.length - 1]![1] = first[1] + 2 * Math.PI;
    }
    if (merged.length === 1 && merged[0]![1] - merged[0]![0] >= 2 * Math.PI - 1e-12) {
      return { kind: "closed" };
    }
    // Generator order: traversal from the ring start; the run
    // containing the start wraps and comes last (clipRing).
    const startAng = Math.atan2(set.startDir.y, set.startDir.x);
    const travel = (th: number) => {
      let d = windingCcw ? th - startAng : startAng - th;
      d = ((d % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      return d;
    };
    // Forward chord (kookgougeislandchord exception, now
    // priceable with the outline in the record —
    // islandchordprice reopen condition): when the island
    // contour vanishes at toolR + allowance and the chord
    // from the run end to its second vertex keeps clip
    // clearance from the outline, the generator flattens
    // forward: flat = chord + len - firstSeg, ending at the
    // run end. The outer-wall half of the gate is automatic
    // on a circular set (chord inside the ring circle). The
    // 0.02 gate slack absorbs 3 dp record rounding and the
    // dense-sample second vertex: boundary chords sit at
    // exactly need by construction (run endpoints are keep-
    // boundary crossings) and the generator forwards them.
    const contourVanished = islandContourLen(isl, toolR + allowance) === null;
    const segSegDist = (
      a: { x: number; y: number }, b: { x: number; y: number },
      c: { x: number; y: number }, d: { x: number; y: number },
    ): number => {
      const ptSeg = (p: { x: number; y: number }, u: { x: number; y: number }, v: { x: number; y: number }) => {
        const ex = v.x - u.x;
        const ey = v.y - u.y;
        const el2 = ex * ex + ey * ey;
        const t = el2 > 0 ? Math.max(0, Math.min(1, ((p.x - u.x) * ex + (p.y - u.y) * ey) / el2)) : 0;
        return Math.hypot(p.x - (u.x + t * ex), p.y - (u.y + t * ey));
      };
      const orient = (p: { x: number; y: number }, u: { x: number; y: number }, v: { x: number; y: number }) =>
        (u.x - p.x) * (v.y - p.y) - (u.y - p.y) * (v.x - p.x);
      if (orient(a, b, c) * orient(a, b, d) < 0 && orient(c, d, a) * orient(c, d, b) < 0) return 0;
      return Math.min(ptSeg(a, c, d), ptSeg(b, c, d), ptSeg(c, a, b), ptSeg(d, a, b));
    };
    const runs = merged.map(([s0, s1]) => {
      const entry = windingCcw ? s0 : s1;
      const exit = windingCcw ? s1 : s0;
      const start = {
        x: set.cx + rK * Math.cos(entry),
        y: set.cy + rK * Math.sin(entry),
      };
      const end = {
        x: set.cx + rK * Math.cos(exit),
        y: set.cy + rK * Math.sin(exit),
      };
      const len = rK * (s1 - s0);
      let flatExtra = 0;
      let runEnd = start;
      if (contourVanished && len > 0) {
        const firstSeg = Math.min(len, Math.max(rK * (Math.PI / 90), 0.25));
        const th2 = entry + (windingCcw ? 1 : -1) * (firstSeg / rK);
        const second = {
          x: set.cx + rK * Math.cos(th2),
          y: set.cy + rK * Math.sin(th2),
        };
        const need = toolR + allowance - 0.01;
        let clear = true;
        for (let i = 0; i < poly.length && clear; i++) {
          if (segSegDist(end, second, poly[i]!, poly[(i + 1) % poly.length]!) < need - 0.02) {
            clear = false;
          }
        }
        if (clear) {
          const mx = (end.x + second.x) / 2;
          const my = (end.y + second.y) / 2;
          let inside = false;
          for (let i = 0; i < poly.length; i++) {
            const a = poly[i]!;
            const b = poly[(i + 1) % poly.length]!;
            if (a.y > my !== b.y > my && mx < ((b.x - a.x) * (my - a.y)) / (b.y - a.y) + a.x) {
              inside = !inside;
            }
          }
          clear = !inside;
        }
        if (clear) {
          flatExtra = Math.max(0, Math.hypot(end.x - second.x, end.y - second.y) - firstSeg);
          runEnd = end;
        }
      }
      return {
        len,
        start,
        end: runEnd,
        flatExtra,
        order: travel(entry),
        wraps: travel(s0) + (s1 - s0) > 2 * Math.PI - 1e-12 && s1 - s0 < 2 * Math.PI,
      };
    });
    runs.sort((m, n) => Number(m.wraps) - Number(n.wraps) || m.order - n.order);
    return {
      kind: "runs",
      runs: runs.map(({ len, start, end, flatExtra }) => ({ len, start, end, flatExtra })),
    };
  };
  const classify = (set: RingSet, rK: number): RingClass => {
    if (clipPoly !== null) return classifyOutline(set, rK);
    if (rectIslProven) return classifyRectIslandRing(set, rK);
    const dCI = Math.hypot(islandCx - set.cx, islandCy - set.cy);
    const minD = Math.abs(rK - dCI);
    const maxD = rK + dCI;
    if (minD >= t) return { kind: "closed" };
    if (maxD < t) return { kind: "empty" };
    // Blocked where dist(P, island centre) < t: by the law of
    // cosines, cos(alpha) = (rK^2 + dCI^2 - t^2) / (2 rK dCI).
    const cosA = Math.max(-1, Math.min(1, (rK * rK + dCI * dCI - t * t) / (2 * rK * dCI)));
    const alpha = Math.acos(cosA);
    const phi = Math.atan2(islandCy - set.cy, islandCx - set.cx);
    // The kept arc's first point in traversal order: the
    // blocked interval is (phi - alpha, phi + alpha) and the
    // traversal is always CCW — offsetLoopRawDetailed
    // normalises every loop to CCW (start preserved), so a
    // CW-recorded outer still flies CCW and enters the kept
    // arc at phi + alpha (v426cwccwrunorder: rect CW est
    // 85.157 vs flown-identical-to-CCW 84.665; the CW branch
    // priced phantom run-order rapids). winding_ccw's
    // presence stays a guard above; its value moves nothing.
    const theta = phi + alpha;
    const len = rK * (2 * Math.PI - 2 * alpha);
    return {
      kind: "runs",
      runs: [{ len, start: { x: set.cx + rK * Math.cos(theta), y: set.cy + rK * Math.sin(theta) } }],
    };
  };

  // Exact rect keep-zone against a circular ring
  // (v426rectislandkeepzone), the classifyRect construction
  // transposed: blocked where the ring point violates
  // islandKeep — inside the outline expanded by
  // g = wallOff - 0.01 (rounded corners); g <= 0 (deep
  // overcut) blocks only the island interior, pointInLoop's
  // half of islandKeep. The blocked boundary is the four
  // offset edge segments plus the four corner arcs (radius
  // g about each corner); its crossings with the ring split
  // the circle into angular intervals, each kept or blocked
  // by its midpoint. A convex keep zone can block two arcs
  // (a long island across the ring), so kept intervals are
  // runs in generator clipRing order: traversal from the
  // ring start, a run split by the start point wraps and
  // comes last. Spurious crossings (the corner circles'
  // non-quarter arcs, inside the blocked zone) split an
  // interval without changing its status; same-status
  // neighbours merge back.
  const classifyRectIslandRing = (set: RingSet, rK: number): RingClass => {
    const g = wallOff - 0.01;
    const [ix0, iy0, ix1, iy1] = isl.bbox_mm;
    const blockedAt = (theta: number): boolean => {
      const x = set.cx + rK * Math.cos(theta);
      const y = set.cy + rK * Math.sin(theta);
      if (g <= 0) return x > ix0 && x < ix1 && y > iy0 && y < iy1;
      const dx = x < ix0 ? ix0 - x : x > ix1 ? x - ix1 : 0;
      const dy = y < iy0 ? iy0 - y : y > iy1 ? y - iy1 : 0;
      return Math.hypot(dx, dy) < g;
    };
    const angles: number[] = [];
    const pushAngle = (theta: number) => {
      let a = theta % (2 * Math.PI);
      if (a < 0) a += 2 * Math.PI;
      angles.push(a);
    };
    // Offset edge lines (the outline itself when g <= 0),
    // crossings kept within the segment's span.
    const e = g > 0 ? g : 0;
    for (const x of [ix0 - e, ix1 + e]) {
      const c = (x - set.cx) / rK;
      if (Math.abs(c) > 1) continue;
      const s = Math.sqrt(Math.max(0, 1 - c * c));
      for (const sgn of [1, -1]) {
        const y = set.cy + sgn * s * rK;
        if (y >= iy0 - 1e-9 && y <= iy1 + 1e-9) pushAngle(Math.atan2(y - set.cy, x - set.cx));
      }
    }
    for (const y of [iy0 - e, iy1 + e]) {
      const s = (y - set.cy) / rK;
      if (Math.abs(s) > 1) continue;
      const c = Math.sqrt(Math.max(0, 1 - s * s));
      for (const sgn of [1, -1]) {
        const x = set.cx + sgn * c * rK;
        if (x >= ix0 - 1e-9 && x <= ix1 + 1e-9) pushAngle(Math.atan2(y - set.cy, x - set.cx));
      }
    }
    // Corner arcs: circle-circle crossings, radius g about
    // each island corner.
    if (g > 0) {
      for (const [px, py] of [
        [ix0, iy0],
        [ix1, iy0],
        [ix1, iy1],
        [ix0, iy1],
      ] as [number, number][]) {
        const dx = px - set.cx;
        const dy = py - set.cy;
        const d = Math.hypot(dx, dy);
        if (d <= 1e-12 || d > rK + g || d < Math.abs(rK - g)) continue;
        const a = (rK * rK - g * g + d * d) / (2 * d);
        const h = Math.sqrt(Math.max(0, rK * rK - a * a));
        const bx = set.cx + (a * dx) / d;
        const by = set.cy + (a * dy) / d;
        for (const sgn of [1, -1]) {
          pushAngle(Math.atan2(by + (sgn * h * dx) / d - set.cy, bx - (sgn * h * dy) / d - set.cx));
        }
      }
    }
    angles.sort((m, n) => m - n);
    const cuts = angles.filter((a, i) => i === 0 || a - angles[i - 1]! > 1e-12);
    if (!cuts.length) return blockedAt(0) ? { kind: "empty" } : { kind: "closed" };
    // Angular intervals between consecutive cuts (wrapping),
    // merged across same-status neighbours.
    const ivs: { a: number; b: number; kept: boolean }[] = [];
    for (let i = 0; i < cuts.length; i++) {
      const a = cuts[i]!;
      const b = i + 1 < cuts.length ? cuts[i + 1]! : cuts[0]! + 2 * Math.PI;
      if (b - a <= 1e-12) continue;
      const kept = !blockedAt((a + b) / 2);
      const last = ivs[ivs.length - 1];
      if (last && last.kept === kept) last.b = b;
      else ivs.push({ a, b, kept });
    }
    if (ivs.length > 1 && ivs[0]!.kept === ivs[ivs.length - 1]!.kept) {
      const first = ivs.shift()!;
      ivs[ivs.length - 1]!.b = first.b + 2 * Math.PI;
    }
    const keptIvs = ivs.filter((iv) => iv.kept && rK * (iv.b - iv.a) > 1e-9);
    if (!keptIvs.length) return { kind: "empty" };
    if (keptIvs.length === 1 && keptIvs[0]!.b - keptIvs[0]!.a >= 2 * Math.PI - 1e-12) {
      return { kind: "closed" };
    }
    // Generator order: traversal from the ring start angle;
    // the run containing the start wraps and comes last (its
    // entry start is the arc's first point in traversal).
    const theta0 = Math.atan2(set.startDir.y, set.startDir.x);
    const order = (iv: { a: number; b: number }): number => {
      const rel = windingCcw ? iv.a - theta0 : theta0 - iv.b;
      return ((rel % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    };
    keptIvs.sort((m, n) => order(m) - order(n));
    return {
      kind: "runs",
      runs: keptIvs.map((iv) => {
        const theta = windingCcw ? iv.a : iv.b;
        return {
          len: rK * (iv.b - iv.a),
          start: { x: set.cx + rK * Math.cos(theta), y: set.cy + rK * Math.sin(theta) },
        };
      }),
    };
  };

  // Classify one rectangular ring (half extents a, b) against
  // the island: blocked perimeter intervals where the ring
  // point violates islandKeep, kept intervals are the runs
  // (generator clipRing order: traversal from the ring start,
  // a run split by the start point wraps and comes last).
  // Island circle: blocked inside the disc of radius t about
  // its centre (per-edge quadratic). Island rectangle:
  // blocked inside its outline expanded by g = wallOff - 0.01
  // (rounded corners); g <= 0 (deep overcut) blocks only the
  // island interior, pointInLoop's half of islandKeep.
  // Start-corner signs are the caller's (rect outer or rect
  // child host, v426ringclipbboxcircle).
  const classifyRect = (
    set: RingSet,
    a: number,
    b: number,
    startSx: number,
    startSy: number,
  ): RingClass => {
    const signs: [number, number][] = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ];
    const startIdx = signs.findIndex(([sx, sy]) => sx === startSx && sy === startSy);
    // Corners in CCW order from the start corner, whatever
    // the recorded winding — the generator normalises to
    // CCW (see classify above, v426cwccwrunorder).
    const corners = [0, 1, 2, 3].map((i) => {
      const [sx, sy] = signs[(startIdx + i) % 4]!;
      return { x: set.cx + sx * a, y: set.cy + sy * b };
    });
    const per = 4 * (a + b);
    const blocked: [number, number][] = [];
    let s0 = 0;
    for (let i = 0; i < 4; i++) {
      const p = corners[i]!;
      const q = corners[(i + 1) % 4]!;
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      const ux = (q.x - p.x) / len;
      const uy = (q.y - p.y) / len;
      // Blocked intervals union over every island in the
      // set (the generator's islandKeep against each); the
      // sort/merge below is the union. Single island pushes
      // exactly the intervals it always did.
      for (const rec of [...set.islands, ...(set.clipIslands ?? [])]) {
      let lo: number | null = null;
      let hi: number | null = null;
      if (!(islRectByRec.get(rec) ?? (rec === isl && islRectProven))) {
        const dx = p.x - (rec.bbox_mm[0] + rec.bbox_mm[2]) / 2;
        const dy = p.y - (rec.bbox_mm[1] + rec.bbox_mm[3]) / 2;
        const t = (rec.bbox_mm[2] - rec.bbox_mm[0]) / 2 + wallOff - 0.01;
        const proj = -(dx * ux + dy * uy);
        const disc = t * t - (dx * dx + dy * dy - proj * proj);
        if (disc > 0) {
          lo = proj - Math.sqrt(disc);
          hi = proj + Math.sqrt(disc);
        }
      } else {
        const g = wallOff - 0.01;
        const [ix0, iy0, ix1, iy1] = rec.bbox_mm;
        if (Math.abs(uy) < 1e-12) {
          const dy = p.y < iy0 ? iy0 - p.y : p.y > iy1 ? p.y - iy1 : 0;
          if (g > 0 ? dy < g : dy === 0 && p.y > iy0 && p.y < iy1) {
            const half = g > 0 ? Math.sqrt(Math.max(g * g - dy * dy, 0)) : 0;
            const xa = ix0 - half;
            const xb = ix1 + half;
            lo = ux > 0 ? xa - p.x : p.x - xb;
            hi = ux > 0 ? xb - p.x : p.x - xa;
          }
        } else {
          const dx = p.x < ix0 ? ix0 - p.x : p.x > ix1 ? p.x - ix1 : 0;
          if (g > 0 ? dx < g : dx === 0 && p.x > ix0 && p.x < ix1) {
            const half = g > 0 ? Math.sqrt(Math.max(g * g - dx * dx, 0)) : 0;
            const ya = iy0 - half;
            const yb = iy1 + half;
            lo = uy > 0 ? ya - p.y : p.y - yb;
            hi = uy > 0 ? yb - p.y : p.y - ya;
          }
        }
      }
      if (lo !== null && hi !== null) {
        const clo = Math.max(0, lo);
        const chi = Math.min(len, hi);
        if (chi > clo) blocked.push([s0 + clo, s0 + chi]);
      }
      }
      s0 += len;
    }
    if (!blocked.length) return { kind: "closed" };
    blocked.sort((m, n) => m[0] - n[0]);
    const kept: [number, number][] = [];
    let cur = 0;
    for (const [blo, bhi] of blocked) {
      if (blo > cur) kept.push([cur, Math.min(blo, per)]);
      cur = Math.max(cur, bhi);
    }
    if (cur < per) kept.push([cur, per]);
    const runs = kept.filter(([klo, khi]) => khi - klo > 1e-9);
    if (!runs.length) return { kind: "empty" };
    const pointAt = (s: number) => {
      let rem = s;
      for (let i = 0; i < 4; i++) {
        const p = corners[i]!;
        const q = corners[(i + 1) % 4]!;
        const len = Math.hypot(q.x - p.x, q.y - p.y);
        if (rem <= len || i === 3) {
          const f = len > 0 ? Math.min(rem / len, 1) : 0;
          return { x: p.x + (q.x - p.x) * f, y: p.y + (q.y - p.y) * f };
        }
        rem -= len;
      }
      return corners[0]!;
    };
    const out = runs.map(([klo, khi]) => ({ len: khi - klo, start: pointAt(klo) }));
    // Wrap-merge: kept at both ends is one run through the
    // ring start, last in generator order (clipRing).
    if (out.length > 1 && runs[0]![0] <= 1e-9 && runs[runs.length - 1]![1] >= per - 1e-9) {
      const first = out.shift()!;
      const last = out.pop()!;
      out.push({ len: first.len + last.len, start: last.start });
    }
    return { kind: "runs", runs: out };
  };

  // Classify one bay ring at offset dK against the island
  // (v426bayclipmirror): the ring is the generator's offset
  // primitive list in canonical frame (bay north, CCW from
  // the SW corner), mapped to actual coords, reversed for a
  // CW wire, rotated to the start corner — then blocked
  // perimeter intervals where the centre path violates
  // islandKeep, kept intervals are the runs (clipRing order,
  // wrap run last). Regimes by dK vs bay radius r, measured
  // first-hand on pocketRings (battery §0):
  //   dK <= r/2: north lines meet the offset bay arc
  //     (radius r-dK, sweep pi + 2 asin(dK/(r-dK)));
  //   r/2 < dK < r: two 270-degree mouth join arcs (radius
  //     dK about the mouth vertices) + bay arc r-dK;
  //   dK >= r: bay arc gone — one join arc (sweep
  //     2pi - atan(2r/dK)) then the GAP CHORD to the west
  //     north line, keep-tested like clipRing samples it
  //     (v426clipringgapchord).
  // A ring forms iff dK < min(W,H)/2 and dK <= the shorter
  // mouth land (the north segments vanish past it).
  const classifyBay = (
    set: RingSet,
    dK: number,
  ):
    | { kind: "closed"; ringLen: number; ringStart: { x: number; y: number } }
    | { kind: "empty"; ringLen: number; ringStart: { x: number; y: number } }
    | {
        kind: "runs";
        runs: { len: number; start: { x: number; y: number } }[];
        ringLen: number;
        ringStart: { x: number; y: number };
      } => {
    const bay = set.bay!;
    const { W, H, c, r } = bay;
    const d = dK;
    type Prim =
      | { kind: "line"; ax: number; ay: number; bx: number; by: number; sc?: number; ec?: number }
      | { kind: "arc"; cx: number; cy: number; R: number; a0: number; sweep: number; sc?: number; ec?: number };
    // Canonical primitives (u,v), CCW from SW corner (0).
    const prims: Prim[] = [
      { kind: "line", ax: d, ay: d, bx: W - d, by: d, sc: 0, ec: 1 },
      { kind: "line", ax: W - d, ay: d, bx: W - d, by: H - d, sc: 1, ec: 2 },
    ];
    if (d <= r / 2) {
      const sq = Math.sqrt(Math.max((r - d) * (r - d) - d * d, 0));
      const beta = Math.asin(Math.min(d / (r - d), 1));
      prims.push(
        { kind: "line", ax: W - d, ay: H - d, bx: c + sq, by: H - d, sc: 2 },
        { kind: "arc", cx: c, cy: H, R: r - d, a0: -beta, sweep: Math.PI + 2 * beta },
        { kind: "line", ax: c - sq, ay: H - d, bx: d, by: H - d, ec: 3 },
      );
    } else if (d < r) {
      prims.push(
        { kind: "line", ax: W - d, ay: H - d, bx: c + r, by: H - d, sc: 2 },
        { kind: "arc", cx: c + r, cy: H, R: d, a0: -Math.PI / 2, sweep: (3 * Math.PI) / 2 },
        { kind: "arc", cx: c, cy: H, R: r - d, a0: 0, sweep: Math.PI },
        { kind: "arc", cx: c - r, cy: H, R: d, a0: 0, sweep: (3 * Math.PI) / 2 },
        { kind: "line", ax: c - r, ay: H - d, bx: d, by: H - d, ec: 3 },
      );
    } else {
      const alpha = Math.atan2(2 * r, d);
      const ex = c + r - d * Math.sin(alpha);
      const ey = H - d * Math.cos(alpha);
      prims.push(
        { kind: "line", ax: W - d, ay: H - d, bx: c + r, by: H - d, sc: 2 },
        { kind: "arc", cx: c + r, cy: H, R: d, a0: -Math.PI / 2, sweep: 2 * Math.PI - alpha },
        // The flown diagonal (v426baycentreoffset): join-arc
        // end straight to the west inset corner — chord to
        // the west mouth line + west north line are never
        // flown separately.
        { kind: "line", ax: ex, ay: ey, bx: d, by: H - d, ec: 3 },
      );
    }
    prims.push({ kind: "line", ax: d, ay: H - d, bx: d, by: d, sc: 3, ec: 0 });
    // Map canonical -> actual (rotation by side).
    const [x0, y0, x1, y1] = bbox;
    const mapPt = (u: number, v: number): [number, number] =>
      bay.side === 0
        ? [x0 + u, y0 + v]
        : bay.side === 1
          ? [x0 + v, y1 - u]
          : bay.side === 2
            ? [x1 - u, y1 - v]
            : [x1 - v, y0 + u];
    const rot = [0, -Math.PI / 2, Math.PI, Math.PI / 2][bay.side]!;
    let actual: Prim[] = prims.map((p) => {
      if (p.kind === "line") {
        const [ax, ay] = mapPt(p.ax, p.ay);
        const [bx, by] = mapPt(p.bx, p.by);
        return { ...p, ax, ay, bx, by };
      }
      const [cx, cy] = mapPt(p.cx, p.cy);
      return { ...p, cx, cy, a0: p.a0 + rot };
    });
    if (!windingCcw) {
      actual = actual.reverse().map((p) =>
        p.kind === "line"
          ? { ...p, ax: p.bx, ay: p.by, bx: p.ax, by: p.ay, sc: p.ec, ec: p.sc }
          : { ...p, a0: p.a0 + p.sweep, sweep: -p.sweep, sc: p.ec, ec: p.sc },
      );
    }
    const rotIdx = actual.findIndex((p) => p.sc === bay.startCorner);
    if (rotIdx > 0) actual = [...actual.slice(rotIdx), ...actual.slice(0, rotIdx)];
    const primLen = (p: Prim) =>
      p.kind === "line" ? Math.hypot(p.bx - p.ax, p.by - p.ay) : p.R * Math.abs(p.sweep);
    const primStart = (p: Prim) =>
      p.kind === "line"
        ? { x: p.ax, y: p.ay }
        : { x: p.cx + p.R * Math.cos(p.a0), y: p.cy + p.R * Math.sin(p.a0) };
    const ringLen = actual.reduce((s, p) => s + primLen(p), 0);
    const ringStart = primStart(actual[0]!);
    // Blocked intervals in ring perimeter parameter s.
    const g = wallOff - 0.01;
    const [ix0, iy0, ix1, iy1] = isl.bbox_mm;
    const blocked: [number, number][] = [];
    // theta in [lo,hi] with A cos + B sin < K.
    const trigLess = (A: number, B: number, K: number, lo: number, hi: number): [number, number][] => {
      const M = Math.hypot(A, B);
      if (M < 1e-12) return K > 0 ? [[lo, hi]] : [];
      if (K >= M) return [[lo, hi]];
      if (K <= -M) return [];
      const phi = Math.atan2(B, A);
      const alpha = Math.acos(Math.max(-1, Math.min(1, K / M)));
      const out: [number, number][] = [];
      for (const k of [-1, 0, 1]) {
        const a = Math.max(lo, phi + alpha + 2 * Math.PI * k);
        const b = Math.min(hi, phi + 2 * Math.PI - alpha + 2 * Math.PI * k);
        if (b > a) out.push([a, b]);
      }
      return out;
    };
    // theta in [lo,hi] with cos theta in (cLo, cHi).
    const cosBand = (cLo: number, cHi: number, lo: number, hi: number): [number, number][] => {
      const aLo = Math.acos(Math.max(-1, Math.min(1, cHi)));
      const aHi = Math.acos(Math.max(-1, Math.min(1, cLo)));
      const out: [number, number][] = [];
      for (const k of [-1, 0, 1]) {
        for (const [a0, b0] of [
          [aLo, aHi],
          [-aHi, -aLo],
        ] as const) {
          const a = Math.max(lo, a0 + 2 * Math.PI * k);
          const b = Math.min(hi, b0 + 2 * Math.PI * k);
          if (b > a) out.push([a, b]);
        }
      }
      return out;
    };
    let sBase = 0;
    for (const p of actual) {
      const L = primLen(p);
      if (L > 1e-12) {
        if (p.kind === "line") {
          const ux = (p.bx - p.ax) / L;
          const uy = (p.by - p.ay) / L;
          if (!bay.islRect) {
            const dx = p.ax - islandCx;
            const dy = p.ay - islandCy;
            const proj = -(dx * ux + dy * uy);
            const disc = t * t - (dx * dx + dy * dy - proj * proj);
            if (disc > 0) {
              const lo = Math.max(0, proj - Math.sqrt(disc));
              const hi = Math.min(L, proj + Math.sqrt(disc));
              if (hi > lo) blocked.push([sBase + lo, sBase + hi]);
            }
          } else if (g > 0) {
            // Distance to the island rect, piecewise
            // quadratic between rect-bound crossings
            // (filledChildRuns' form, chord included).
            const cuts = [0, L];
            for (const [pp, uu, blo, bhi] of [
              [p.ax, ux, ix0, ix1],
              [p.ay, uy, iy0, iy1],
            ] as const) {
              if (Math.abs(uu) < 1e-12) continue;
              for (const bound of [blo, bhi]) {
                const s = (bound - pp) / uu;
                if (s > 0 && s < L) cuts.push(s);
              }
            }
            cuts.sort((a, b) => a - b);
            for (let ci = 0; ci + 1 < cuts.length; ci++) {
              const s0 = cuts[ci]!;
              const s1 = cuts[ci + 1]!;
              if (s1 - s0 < 1e-12) continue;
              const mid = (s0 + s1) / 2;
              const mx = p.ax + ux * mid;
              const my = p.ay + uy * mid;
              const [px, qx] = mx < ix0 ? [-ux, ix0 - p.ax] : mx > ix1 ? [ux, p.ax - ix1] : [0, 0];
              const [py, qy] = my < iy0 ? [-uy, iy0 - p.ay] : my > iy1 ? [uy, p.ay - iy1] : [0, 0];
              const A = px * px + py * py;
              const B = 2 * (px * qx + py * qy);
              const C = qx * qx + qy * qy - g * g;
              if (A < 1e-12) {
                if (C < 0) blocked.push([sBase + s0, sBase + s1]);
                continue;
              }
              const disc = B * B - 4 * A * C;
              if (disc <= 0) {
                if (A * mid * mid + B * mid + C < 0) blocked.push([sBase + s0, sBase + s1]);
                continue;
              }
              const lo = Math.max(s0, (-B - Math.sqrt(disc)) / (2 * A));
              const hi = Math.min(s1, (-B + Math.sqrt(disc)) / (2 * A));
              if (hi > lo) blocked.push([sBase + lo, sBase + hi]);
            }
          } else {
            // g <= 0: blocked only inside the island rect
            // (Liang-Barsky clip of the segment).
            let lo = 0;
            let hi = L;
            for (const [pp, uu, blo, bhi] of [
              [p.ax, ux, ix0, ix1],
              [p.ay, uy, iy0, iy1],
            ] as const) {
              if (Math.abs(uu) < 1e-12) {
                if (pp <= blo || pp >= bhi) { lo = 1; hi = 0; }
                continue;
              }
              let a = (blo - pp) / uu;
              let b = (bhi - pp) / uu;
              if (a > b) [a, b] = [b, a];
              lo = Math.max(lo, a);
              hi = Math.min(hi, b);
            }
            if (hi > lo) blocked.push([sBase + lo, sBase + hi]);
          }
        } else {
          // Arc: blocked theta intervals, mapped to s.
          const lo = Math.min(p.a0, p.a0 + p.sweep);
          const hi = Math.max(p.a0, p.a0 + p.sweep);
          const toS = (ivs: [number, number][]) => {
            for (const [a, b] of ivs) {
              const sa = sBase + p.R * Math.abs(a - p.a0);
              const sb = sBase + p.R * Math.abs(b - p.a0);
              blocked.push([Math.min(sa, sb), Math.max(sa, sb)]);
            }
          };
          if (!bay.islRect) {
            const A = 2 * p.R * (p.cx - islandCx);
            const B = 2 * p.R * (p.cy - islandCy);
            const K =
              t * t - p.R * p.R - ((p.cx - islandCx) ** 2 + (p.cy - islandCy) ** 2);
            toS(trigLess(A, B, K, lo, hi));
          } else {
            // Rect island: split at rect-bound crossings;
            // per piece the region (which side of each bound)
            // is fixed and dist^2 is a trig form.
            const cuts = [lo, hi];
            for (const bound of [ix0, ix1]) {
              const cv = (bound - p.cx) / p.R;
              if (Math.abs(cv) < 1) {
                const a = Math.acos(cv);
                for (const th of [a, -a]) {
                  for (const k of [-1, 0, 1]) {
                    const v = th + 2 * Math.PI * k;
                    if (v > lo && v < hi) cuts.push(v);
                  }
                }
              }
            }
            for (const bound of [iy0, iy1]) {
              const sv = (bound - p.cy) / p.R;
              if (Math.abs(sv) < 1) {
                const a = Math.asin(sv);
                for (const th of [a, Math.PI - a]) {
                  for (const k of [-1, 0, 1]) {
                    const v = th + 2 * Math.PI * k;
                    if (v > lo && v < hi) cuts.push(v);
                  }
                }
              }
            }
            cuts.sort((a, b) => a - b);
            for (let ci = 0; ci + 1 < cuts.length; ci++) {
              const t0 = cuts[ci]!;
              const t1 = cuts[ci + 1]!;
              if (t1 - t0 < 1e-12) continue;
              const tm = (t0 + t1) / 2;
              const mx = p.cx + p.R * Math.cos(tm);
              const my = p.cy + p.R * Math.sin(tm);
              const sx = mx < ix0 ? -1 : mx > ix1 ? 1 : 0;
              const sy = my < iy0 ? -1 : my > iy1 ? 1 : 0;
              if (g <= 0) {
                if (sx === 0 && sy === 0) toS([[t0, t1]]);
                continue;
              }
              if (sx === 0 && sy === 0) {
                toS([[t0, t1]]);
              } else if (sx !== 0 && sy !== 0) {
                const bx = sx < 0 ? ix0 : ix1;
                const by = sy < 0 ? iy0 : iy1;
                const A = 2 * p.R * (p.cx - bx);
                const B = 2 * p.R * (p.cy - by);
                const K = g * g - p.R * p.R - ((p.cx - bx) ** 2 + (p.cy - by) ** 2);
                toS(trigLess(A, B, K, t0, t1));
              } else if (sx !== 0) {
                const bx = sx < 0 ? ix0 : ix1;
                const a = p.cx - bx;
                toS(cosBand((-g - a) / p.R, (g - a) / p.R, t0, t1));
              } else {
                const by = sy < 0 ? iy0 : iy1;
                const b = p.cy - by;
                // |R sin + b| < g via cos(theta - pi/2).
                toS(
                  cosBand((-g - b) / p.R, (g - b) / p.R, t0 - Math.PI / 2, t1 - Math.PI / 2).map(
                    ([a, bb]) => [a + Math.PI / 2, bb + Math.PI / 2] as [number, number],
                  ),
                );
              }
            }
          }
        }
      }
      sBase += L;
    }
    if (!blocked.length) return { kind: "closed", ringLen, ringStart };
    blocked.sort((m, n) => m[0] - n[0]);
    const kept: [number, number][] = [];
    let cur = 0;
    for (const [blo, bhi] of blocked) {
      if (blo > cur) kept.push([cur, Math.min(blo, ringLen)]);
      cur = Math.max(cur, bhi);
    }
    if (cur < ringLen) kept.push([cur, ringLen]);
    const runsIv = kept.filter(([klo, khi]) => khi - klo > 1e-9);
    if (!runsIv.length) return { kind: "empty", ringLen, ringStart };
    const pointAt = (s: number) => {
      let rem = s;
      for (const p of actual) {
        const L = primLen(p);
        if (rem <= L || p === actual[actual.length - 1]) {
          if (p.kind === "line") {
            const f = L > 0 ? Math.min(rem / L, 1) : 0;
            return { x: p.ax + (p.bx - p.ax) * f, y: p.ay + (p.by - p.ay) * f };
          }
          const th = p.a0 + Math.sign(p.sweep) * Math.min(rem / p.R, Math.abs(p.sweep));
          return { x: p.cx + p.R * Math.cos(th), y: p.cy + p.R * Math.sin(th) };
        }
        rem -= L;
      }
      return ringStart;
    };
    const out = runsIv.map(([klo, khi]) => ({ len: khi - klo, start: pointAt(klo) }));
    if (out.length > 1 && runsIv[0]![0] <= 1e-9 && runsIv[runsIv.length - 1]![1] >= ringLen - 1e-9) {
      const first = out.shift()!;
      const last = out.pop()!;
      out.push({ len: first.len + last.len, start: last.start });
    }
    return { kind: "runs", runs: out, ringLen, ringStart };
  };

  // Build the entries, in generator order: each set's rings
  // in k order (grouped into chains), then that set's island
  // contours. A run is its own entry; a non-consecutive closed
  // ring re-enters (ramp + flat every level).
  const entries: IslandEntry[] = [];
  for (const set of sets) {
    if (set.rescueBound) {
      // Rescued-vanish bound (v426islandchildvanish): one
      // first-ring entry at the offset-0 perimeter per
      // level; the set's island contours (a child hosting
      // the island) still price below, as today.
      entries.push({
        firstLen: set.rescueBound.len,
        firstKind: "first-ring",
        chain: [],
        start: set.rescueBound.start,
        end: set.rescueBound.start,
      });
      for (const island of set.islands) {
        const contourLen = islandContourLen(island, toolR + allowance);
        if (contourLen === null) continue;
        const cStart = {
          x: island.start_mm[0] + (toolR + allowance) * island.outward_mm[0],
          y: island.start_mm[1] + (toolR + allowance) * island.outward_mm[1],
        };
        entries.push({ firstLen: contourLen, firstKind: "reentered", chain: [], start: cStart, end: cStart });
      }
      continue;
    }
    if (set.filledRuns && !set.clip) {
      // A straddled set (clip=true, no hosted islands) keeps
      // the ring model below: its rings clip against the
      // island in stepped form (v426islanddiscassign §5 —
      // the clip flag replaces the islands.length gate).
      // Filled child: every clipped run is its own
      // re-entered entry (ramp + flat backward), in ring
      // order; no island contours belong to this set.
      for (const run of set.filledRuns) {
        entries.push({
          firstLen: run.len,
          firstKind: "reentered",
          chain: [],
          start: run.start,
          end: run.start,
        });
      }
      continue;
    }
    let entry: IslandEntry | null = null;
    let prevK = -1;
    let lastWasRun = false;
    let firstItem = true;
    for (let k = 0; k <= 200; k++) {
      const dK = wallOff + k * pitch;
      const rK = set.r - dK;
      // Rectangular outer: the ring forms iff both half
      // extents survive the inset (dK < min(hw, hh), the
      // rectangle's collapse); the bbox half-width r bound
      // would price vanished rings of a wide-but-thin outer.
      const rectA = set.rect ? set.rect.hw - dK : 0;
      const rectB = set.rect ? set.rect.hh - dK : 0;
      // Bay outer: ring forms iff dK < min(W,H)/2 and, in
      // the d >= r diagonal regime, dK <= min(trailing land,
      // leading land + 2r) (v426baycentreoffset bound —
      // leading-short rings form past the shorter land);
      // d < r keeps the shorter-land bound.
      const bayForms =
        !set.bay ||
        (dK < Math.min(set.bay.W, set.bay.H) / 2 &&
          dK <=
            (dK >= set.bay.r
              ? Math.min(set.bay.c - set.bay.r, set.bay.W - set.bay.c + set.bay.r)
              : Math.min(set.bay.c - set.bay.r, set.bay.W - set.bay.c - set.bay.r)) +
              1e-9);
      if (set.bay ? !bayForms : set.rect ? rectA <= 0 || rectB <= 0 : rK <= 0) break;
      // Child collapse cap (v426islandcollapse, steinerchild
      // §4.4): the bbox half-width bounds a circular child's
      // rings exactly, but a wide-but-thin child's rings
      // vanish at its collapse_mm, well inside the bbox
      // bound — a rect 20x6 child (collapse 3.026 <= wallOff
      // 3.175) is skipped by the generator (tool_too_large,
      // flown incr 0) yet priced +3.245/level here, and a
      // rect 20x8 (collapse 4.026) priced its vanished inner
      // rings (+0.239). A ring forms iff dK < collapse_mm —
      // the loop_rings convention (collapse > genWallOff) at
      // each ring's own offset, wallOff carrying allowance/
      // overcut; deeper k only grows dK, so break. The set's
      // island contours are not rings and stay priced below.
      // The 1e-9 absorbs float summation at exact-decimal
      // equality (v426steinerchildrough: dK at k=2 under
      // EM6.35 is 8.254999999999999 vs a recorded collapse
      // of 8.255, pricing a clamped-zero ring's chain feed
      // +0.085/level); collapse is ceil-3dp, so no ring
      // whose recorded collapse exceeds dK by a real
      // increment (>= 0.001) is eaten.
      // Raised collapse (v426raisedcollapsechild, decision
      // record): on a pinched child the pinch-guarded
      // collapse is the LAST forming band, so this cap can
      // charge rings past the generator's first-null
      // sequence break (spike w1.5 EM3.175: incr 72.514 s
      // vs flown 0 rings; EM6.35: 10.597 vs 10.343) —
      // bounded by the bbox half-width ring bound above,
      // err-toward-charging. Band-aware / first-null caps
      // were refuted by census (sub-scan-step forming
      // bands, both-sign sequence errors, under-charge
      // risk; see raised_collapse_child.test.ts). The
      // scalar cap stands.
      if (set.collapseMm !== undefined && dK >= set.collapseMm - 1e-9) break;
      const bayCls = set.bay ? classifyBay(set, dK) : null;
      // Raw vs filled tip add-back, disjoint by construction:
      // tipRaw requires an unfilled set on its raw shrink
      // baseline; filledTipArcs rides only a filled child on
      // its plausible shrink baseline. Never both.
      const kinkDelta = set.filledKink
        ? filledKinkDelta(set.filledKink, dK, set.perim)
        : null;
      const ringBase =
        kinkDelta !== null && set.ringLenAt(dK) > 0
          ? Math.max(0.0, set.ringLenAt(dK) + kinkDelta)
          : (set.filledTrim
              ? filledTrimContour(
                  set.filledTrim.records, set.filledTrim.dia, dK, set.perim,
                  set.filledTrim.shrink,
                )
              : null) ?? set.ringLenAt(dK);
      const ringLenHead = Math.max(
        0.0,
        ringBase > 0 && set.tipRaw && !set.trimmed && !set.filledTrim && kinkDelta === null
          ? ringBase + tipArcDelta(set.tipArcs, dK, set.perim)
          : ringBase > 0 && set.filledTipArcs !== undefined
            ? ringBase + filledTipDelta(set.filledTipArcs, dK, set.perim)
            : ringBase,
      );
      const ringLen = bayCls ? bayCls.ringLen : ringLenHead;
      // Rect child rings start at the offset corner
      // (v426islandchildshape), rect outer rings at the inset
      // corner (v426islandouterrect); every other set on its
      // bbox circle. The entry end follows the last ring's
      // start, so the next entry's / level's rapid moves.
      const ringStart = bayCls
        ? bayCls.ringStart
        : set.rectCorner
          ? {
              x: set.rectCorner.x + set.rectCorner.sx * dK,
              y: set.rectCorner.y + set.rectCorner.sy * dK,
            }
          : set.rect
            ? { x: set.cx + set.rect.sx * rectA, y: set.cy + set.rect.sy * rectB }
            : { x: set.cx + rK * set.startDir.x, y: set.cy + rK * set.startDir.y };
      // Chained-ring connector: corner-to-corner diagonal
      // for a rect/bay set, the ring feed factor otherwise
      // (fac is 1 in this branch — corner_angles_deg is
      // empty by guard — so non-rect sets are unchanged).
      const connector = pitch * (set.rectCorner || set.rect || set.bay ? Math.SQRT2 : fac);
      if (!set.clip) {
        // No island clips this set: every ring is closed.
        if (firstItem) {
          entry = { firstLen: ringLen, firstKind: "first-ring", chain: [], start: ringStart, end: ringStart };
          entries.push(entry);
        } else if (!lastWasRun && k === prevK + 1 && entry !== null) {
          entry.chain.push(ringLen + connector);
          entry.end = ringStart;
        } else {
          entry = { firstLen: ringLen, firstKind: "reentered", chain: [], start: ringStart, end: ringStart };
          entries.push(entry);
        }
        prevK = k;
        lastWasRun = false;
        firstItem = false;
        continue;
      }
      // A rect child hosting the island clips its inset-
      // rectangle rings shape-true when the island's class
      // is proven (rect keep zone or circle disc); an
      // unproven island keeps the disc classify on the
      // bbox circle byte-identical (v426ringclipbboxcircle).
      const childRectA = set.rectRing ? set.rectRing.hw - dK : 0;
      const childRectB = set.rectRing ? set.rectRing.hh - dK : 0;
      if (set.rectRing && (islRectProven || islCircleProven) && (childRectA <= 0 || childRectB <= 0)) {
        break; // inset rectangle collapsed; deeper rings form no more
      }
      const cls = bayCls ?? (set.rect
        ? classifyRect(set, rectA, rectB, set.rect.sx, set.rect.sy)
        : set.rectRing && (islRectProven || islCircleProven)
          ? classifyRect(set, childRectA, childRectB, set.rectRing.sx, set.rectRing.sy)
          : classify(set, rK));
      if (cls.kind === "empty") {
        // An empty ring produces NO item in the generator's
        // ring list (pocketRings does not push it), so it
        // consumes neither the set's first entry nor the
        // chain: the next non-empty ring is still the first
        // item, and the k+1 chain check still reads the last
        // TRAVERSED ring's k. Touch nothing here.
        continue;
      }
      if (cls.kind === "closed") {
        if (firstItem) {
          entry = { firstLen: ringLen, firstKind: "first-ring", chain: [], start: ringStart, end: ringStart };
          entries.push(entry);
        } else if (!lastWasRun && k === prevK + 1 && entry !== null) {
          entry.chain.push(ringLen + connector);
          entry.end = ringStart;
        } else {
          entry = { firstLen: ringLen, firstKind: "reentered", chain: [], start: ringStart, end: ringStart };
          entries.push(entry);
        }
        prevK = k;
        lastWasRun = false;
        firstItem = false;
      } else {
        // Clipped run(s): each its own entry, ramp + flat
        // backward (a rectangular ring or a rect island's
        // keep zone can split a ring into several kept
        // intervals; the disc model keeps one arc).
        const runs = cls.runs;
        for (const run of runs) {
          const runEntry: IslandEntry = {
            firstLen: run.len,
            firstKind: "reentered",
            chain: [],
            start: run.start,
            end: (run as { end?: { x: number; y: number } }).end ?? run.start,
            ...((run as { flatExtra?: number }).flatExtra
              ? { flatExtra: (run as { flatExtra?: number }).flatExtra }
              : {}),
          };
          entry = runEntry;
          entries.push(runEntry);
        }
        prevK = k;
        lastWasRun = true;
        firstItem = false;
      }
    }
    // A rectangular set that traversed no ring (none forms
    // at the wall offset, or every ring clips empty) flies
    // no island contour either — buildPocket skips the loop
    // whole when pocketRings returns no rings (rect 80x6 /
    // island R2: flown 0, contour alone priced 3.032).
    if ((set.rect || set.bay) && firstItem) continue;
    // This set's island contours (outward offset toolR +
    // allowance, CW): always re-entered from clearance, ramp
    // + flat (2x) at every level. The contour length is
    // islandContourLen (perim + F*(toolR + allowance), null
    // when the notch pinch vanishes it — the generator skips
    // it whole, no entry); its start is the island start +
    // (toolR + allowance)*outward.
    for (const island of set.islands) {
      const contourLen = islandContourLen(island, toolR + allowance);
      if (contourLen === null) continue; // vanished: no contour, no entry
      const cStart = {
        x: island.start_mm[0] + (toolR + allowance) * island.outward_mm[0],
        y: island.start_mm[1] + (toolR + allowance) * island.outward_mm[1],
      };
      entries.push({ firstLen: contourLen, firstKind: "reentered", chain: [], start: cStart, end: cStart });
    }
  }
  // Rectangular outer with no traversed ring and no child
  // entries: the generator flies nothing (above), exact 0 —
  // the MRR fallback would price 10.634 on rect 80x6.
  if (!entries.length) return rectOuter || bayOuter ? { t: 0, concaveClipBound: false } : null;

  // Price the entries per level: feed + one plunge feed +
  // one retract + one horizontal rapid per entry per level.
  // The first entry of level 0 takes the nominal 10 mm
  // approach (its true horizontal is the approach from the
  // previous operation's end — E3's domain); every later
  // horizontal is the real start-to-start distance (the
  // previous entry ends at its last item's start).
  let total = 0.0;
  let prevEnd: { x: number; y: number } | null = null;
  for (let li = 0; li < nPasses; li++) {
    const isBottom = li === nPasses - 1;
    const levelDepth = Math.min((li + 1) * stepdown, depth);
    for (let ei = 0; ei < entries.length; ei++) {
      const en = entries[ei]!;
      // Ramp traversals at true 3D length (v426ramphoriz): the
      // first ring ramps prevZ -> levelZ (drop = the level step,
      // partial last level less) and flats only on the bottom
      // level; a re-entered item ramps from entryZ (drop
      // min(stepdown, depth) every level) then flats. Chain
      // rings are flat at levelZ.
      const firstDrop = levelDepth - Math.min(li * stepdown, depth);
      const reDrop = Math.max(0.0, Math.min(stepdown, depth));
      let feedLen =
        en.firstKind === "first-ring"
          ? Math.hypot(en.firstLen, firstDrop) + (isBottom ? en.firstLen : 0)
          : Math.hypot(en.firstLen, reDrop) + en.firstLen;
      feedLen += en.flatExtra ?? 0;
      for (const c of en.chain) feedLen += c;
      total += feedLen / feed;
      // Entry plunge at its flown depth (v426plungeentry): the
      // first ring feeds to prevZ (depth li*stepdown), a
      // re-entered item only to entryZ — one stepdown above
      // the level, capped at the top and never below prevZ —
      // which is shallower than prevZ on a partial last level.
      // Same entryDepth form as estPocketFilled.
      const prevDepth = li === 0 ? 0.0 : Math.min(li * stepdown, depth);
      const entryDepth = Math.min(prevDepth, Math.max(0.0, levelDepth - stepdown));
      total += (gap + (en.firstKind === "first-ring" ? prevDepth : entryDepth)) / plunge;
      total += (gap + levelDepth) / RAPID_MM_S;
      const horiz =
        li === 0 && ei === 0
          ? APPROACH_MM
          : prevEnd === null
            ? APPROACH_MM
            : Math.hypot(en.start.x - prevEnd.x, en.start.y - prevEnd.y);
      total += horiz / RAPID_MM_S;
      prevEnd = en.end;
    }
  }
  // Proven-concave rect-admitted island (see header): the
  // clip price is a lower bound, maxed against the fallback
  // by the caller. The area band is the honest pocket area
  // (outer rect minus an island inside its bbox); outside
  // it the fallback's MRR would price an invented area.
  const cf = isl.contour_factor;
  const provenNotRect =
    (typeof cf === "number" && Number.isFinite(cf) && cf > 0 && cf < 6.2825) ||
    (Array.isArray(isl.kink_joins_out) &&
      isl.kink_joins_out.some(
        (kj) =>
          Array.isArray(kj) &&
          Number.isFinite(kj[0]) && kj[0] > 0 && kj[0] < Math.PI &&
          Number.isFinite(kj[1]) && Number.isFinite(kj[2]),
      ));
  const outerArea = outerW * outerH;
  const layerArea = e.area_mm2;
  const concaveClipBound =
    witnessRefusedClipBound ||
    (rectOuter !== null &&
    rectOuter.islRect &&
    provenNotRect &&
    childOuters.length === 0 &&
    typeof layerArea === "number" &&
    Number.isFinite(layerArea) &&
    layerArea >= outerArea - islW * islH - Math.max(0.01, 0.001 * outerArea) &&
    layerArea < outerArea);
  return { t: total, concaveClipBound };
}
/** Facing clearance gap (V4.24 E1): the generator's clearance
 * plane sits stockTop + 5.0 mm (toolpaths.ts cmdToolpaths) and a
 * facing layer's levels hang below the STOCK top, so every entry
 * plunges 5.0 + cumDrop. This is NOT clearanceGapMm (clearance
 * minus PART top — right for pockets, wrong for facing on short
 * parts in merged jobs: kook P02's clearanceGapMm is 93.1 mm
 * because a third part sits at z=100). Keep in lockstep with
 * the generator's `clearanceZ = stockTop + 5.0`. */
const FACING_CLEARANCE_MM = 5.0;

/** Facing estimator (V4.24 E1, port of V3's _est_facing).
 * Mirrors V4's buildFacing (toolpaths.ts) move for move, in V4's
 * terms:
 * - one contour pass per outer loop per level (V4.14), length
 *   the Steiner offset perimeter (perim - 2*pi*toolR; the
 *   classifier emits no shrink on facing layers, so rectangular
 *   outlines over-price by up to (8-2*pi)*toolR per level, ~1%
 *   of the layer — accepted, filed not fixed);
 * - a raster of horizontal runs at stepover, one per line
 *   (grid ys inside the inset band plus the yBot/yTop boundary
 *   lines plus the edgeYs inset lines (ey ± toolR, V4.16
 *   facing-edgeYs) the classifier ships in `edge_ys_mm`,
 *   mirroring facingRaster's line set: P04 +2 lines, kook P02
 *   +4 — the E1 model's largest residual, closed by this port
 *   (P04 gap -14.95 -> -1.47 s; P02 -1205.26 -> +47.39 s, the
 *   remainder being the rapid model below, not the lines);
 * - every raster run re-enters from clearance (connectSafe never
 *   passes on the five jobs: the zigzag connect is a chord
 *   across a curved wall, and the snapped endpoints sit in the
 *   [toolR-0.01, toolR-0.005) band the connect test rejects), and
 *   every surviving outer contour enters from clearance too, so
 *   entries/level = lines + hasContour + (runs - lines) +
 *   max(0, contours - hasContour) when the est carries
 *   facing_outlines_mm (V4.26 facingperouterentry: the delta
 *   terms are facingFlownEntries over the outlines — a U notch
 *   flies 29 runs on 17 lines, two outers fly 2 contours; the
 *   contour delta is floored at 0 because a tuple-outline
 *   offsetLoop null is not proof the generator contour
 *   vanished (machined's r8 rounded rect: tuple offset null at
 *   dia 6.35/3.175, generator contour survives — census Dec 10,
 *   2026), so a pinch-vanished contour keeps its phantom term.
 *   Census: single outer, runs == lines on all five jobs and
 *   441 swept checks, delta 0 at every plan tool and every
 *   swept dia, so production prices do not move).
 *   ConnectSafe passes (v426facingconnectfeed, huge-radius
 *   arc at a tiny tool only) subtract from entries and add
 *   their connect length at feed: entries = runs +
 *   max(hasContour, contours) - connectPasses, floored.
 *   Each entry
 *   is a plunge feed of (clearance + cumDrop) at plunge rate — V4 has no
 *   rapid-to-approach, and V3's (1+drop) term must NOT be
 *   ported (it is off by ~47x in V4);
 * - vertical rapids down to approach and up to clearance per
 *   entry, plus one horizontal traverse per level boundary.
 * On the five jobs' 13 facing layers this prices motion at
 * mean |error| 1.4%, max 3.0% (E1's model before the edgeYs
 * port: 2.8% / 10.8%; old estPocket: 35.4%). In seconds the
 * two deep kookabus layers sit at -62.0 s / +47.4 s — the
 * rapid model (a phantom retract per level + the horizontal
 * mis-split, filed as a follow-up), not the line count. */
/** The facing raster line Ys (V4.24 E3 entry/exit redesign):
 * the sorted Ys of the raster lines the generator runs —
 * grid lines at y0 + k*stepover in the inset band, plus the
 * yBot/yTop boundary lines when no grid line covers them,
 * plus an inset line on each side of every horizontal edge
 * (edge_ys_mm ± toolR). A verbatim port of facingRaster's
 * line set (the same collection estFacing mirrors, including
 * the edgeYs inset lines — V4.16 facing-edgeYs); estFacing
 * takes its length as the exact flown run-length sum and
 * its entry count as the flown line count (union below).
 * line end is (xEnd, yLast) with yLast the topmost Y. [] when
 * the outline is narrower than the tool diameter (h <=
 * 2*toolR) or there is no bbox. */
export function facingLineYs(
  bbox: [number, number, number, number] | null,
  edgeYsMm: number[],
  toolR: number,
  stepover: number,
): number[] {
  // Implausible bbox (v426swingdmaxnan): no raster lines —
  // a hostile height must not unbound the grid loop below.
  if (!plausibleBbox(bbox)) return [];
  // Hostile tool/stepover (v426facingngridceil): callers clamp
  // stepover >= 0.1 today, but unguarded this function invents
  // lines (NaN toolR: NaN lines; negative toolR: lines outside
  // the bbox; NaN/Inf/negative stepover: the boundary pair)
  // and stepover <= 0 makes nGrid infinite — the loop never
  // terminates. No lines for a non-finite or negative radius
  // or a non-positive/non-finite stepover.
  if (!Number.isFinite(toolR) || toolR < 0) return [];
  if (!Number.isFinite(stepover) || stepover <= 0) return [];
  const y0 = bbox[1];
  const y1 = bbox[3];
  const h = Math.max(0, y1 - y0);
  if (h <= 2 * toolR) return [];
  // Tiny positive stepover unbounds the loop the same way:
  // plausibleBbox caps h at 10000 and callers clamp stepover
  // >= 0.1, so no legit call exceeds 100000 grid lines.
  if (h / stepover > 100_000) return [];
  // Bare ceil, deliberately NOT ceil(h/stepover - 1e-9)
  // (v426facingngridceil decision): facingRaster uses the
  // identical bare ceil, and the extra iteration a height a
  // hair over k*stepover buys clamps to y1, outside the inset
  // band here and run-less in the generator — no phantom line
  // (3240-case rect sweep + 361 five-job/corpus rows,
  // candidate == flown everywhere; estFacing continuous
  // across k*stepover). An eps ceil would change the bound
  // without changing legit output and would diverge from the
  // generator for a near-zero tool radius, where the clamped
  // y1 line is in-band and flown.
  const nGrid = Math.max(0, Math.ceil(h / stepover));
  const valid: number[] = [];
  for (let k = 0; k <= nGrid; k++) {
    const y = Math.min(y0 + k * stepover, y1);
    if (y >= y0 + toolR - 1e-9 && y <= y1 - toolR + 1e-9) valid.push(y);
  }
  const yBot = y0 + toolR;
  const yTop = y1 - toolR;
  if (!valid.some((y) => Math.abs(y - yBot) <= 0.05)) valid.push(yBot);
  if (!valid.some((y) => Math.abs(y - yTop) <= 0.05)) valid.push(yTop);
  for (const ey of Array.isArray(edgeYsMm) ? edgeYsMm : []) {
    // A non-finite edge Y would pass both gates below (NaN
    // comparisons are false) and add phantom lines.
    if (typeof ey !== "number" || !Number.isFinite(ey)) continue;
    for (const y of [ey + toolR, ey - toolR]) {
      if (y < y0 - 1e-9 || y > y1 + 1e-9) continue;
      if (valid.some((l) => Math.abs(l - y) <= 0.05)) continue;
      valid.push(y);
    }
  }
  return valid.sort((a, b) => a - b);
}

export function estFacing(
  layer: PlanInputLayer,
  toolIn: PlanTool,
  st: ToolplanSettings,
): number {
  const tool = guardedEstTool(toolIn);
  if (tool === null) return 0;
  layer = guardedDescriptorLayer(layer);
  const e = layer.est;
  const area = e.area_mm2 ?? 0;
  const perim = e.perimeter_mm ?? 0;
  const depth = depthMm(layer);
  // Zero-depth facing (V4.26 facingphantomzero): the part top
  // IS the stock top, buildFacing's zLevels is empty and the
  // generator flies nothing (zero-move entry, zero_depth skip)
  // — price nothing. passes() floors at one level, so without
  // this the full raster+contour was phantom-priced (kookabus
  // P01 153.2 s, machined 77.8 s, real P01 33.4 s, Dec 10
  // census) and, seconds > 0, its entry/exit anchored phantom
  // E3 travel (real +85.233 mm, machined +25.670 mm as first
  // entry). Seconds 0 is the existing orderTravelMm /
  // firstApproachCount skip, so travel and approach netting
  // drop with it; the facing tool (largest that fits) and cut
  // order do not read seconds and are unchanged. A bogus
  // depth (negative, NaN, infinite — stored/hand records)
  // flies nothing either and prices 0, never NaN or an
  // unbounded level loop. Positive finite depth is untouched.
  if (!(depth > 0) || !Number.isFinite(depth)) return 0;
  const bbox = e.bbox_mm ?? null;
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const stepdown = Math.max(tool.stepdown_mm, 0.1);
  const stepover = Math.max(tool.stepover_mm, 0.1);
  const toolR = tool.dia_mm / 2.0;
  void st;
  const n = passes(depth, stepdown);
  // Level drops: stepdown except the last, which lands exactly
  // on the part top (sum of drops = depth). cumDrop_li is the
  // depth reached at level li — the entry plunges
  // FACING_CLEARANCE_MM + cumDrop_li.
  const cumDrops: number[] = [];
  let cum = 0;
  for (let li = 0; li < n; li++) {
    cum += li === n - 1 ? depth - (n - 1) * stepdown : stepdown;
    cumDrops.push(cum);
  }
  // Raster line count (mirror facingRaster's line set, INCLUDING
  // the edgeYs inset lines — V4.16 facing-edgeYs): grid lines at
  // y0 + k*stepover whose y lies in the inset band, plus the
  // yBot/yTop boundary lines when no grid line covers them, plus
  // an inset line on each side of every horizontal edge (ey ±
  // toolR) the classifier shipped in `edge_ys_mm`. The collection
  // is the classifier's (a verbatim port of facingRaster's: a
  // line seg with |p1.y - p2.y| < 1e-9, rounded to 1e-6); the
  // bounds check (y in [y0, y1]) and the 0.05 near-line gate are
  // facingRaster's verbatim. Where the geometry differs, say so:
  // the generator gates against the ACTUAL lines (a grid line
  // that produced no runs is not in its set) and drops an inset
  // whose runsAt returns no runs; the candidate set gates
  // against its grid+boundary Ys and counts every candidate
  // without a runs check, so it over-counts where a candidate
  // falls in empty space (a tab narrower than the tool: 5 of
  // 13 candidates empty, +12.162 s of phantom entries at
  // depth 6 — v426facinglinecount) and under-counts
  // multi-outer layers (the union-bbox set collapses the
  // per-outer lines: 13 candidate vs 18 flown). A layer
  // without edge_ys_mm prices the grid+boundary lines only
  // (the pre-fix behaviour). No raster line fits when the
  // outline is narrower than the tool diameter (h <= 2*toolR).
  // Entry/plunge/rapid pricing therefore takes the FLOWN
  // line count when the est carries facing_outlines_mm
  // (facingFlownLineCount over the facingRasterEnds
  // replication, summed per outer); the candidate count
  // still prices the raster cutting length below (cutting
  // seconds unchanged by this slice — the exact flown
  // run-length sum is a filed residual). No outlines (old
  // estimate / freeform outline) keeps the candidate count
  // for entries too, byte-identical. Census Dec 10, 2026:
  // candidate == flown on every five-job facing (all plans,
  // swept over 9 standard dias) and 35 corpus facings x 9
  // dias, so production prices do not move.
  let h = 0;
  if (bbox !== null) h = Math.max(0, bbox[3] - bbox[1]);
  const nLines = facingLineYs(bbox, e.edge_ys_mm ?? [], toolR, stepover).length;
  const entryLines = facingFlownLineCount(e, toolR, stepover) ?? nLines;
  // Contour pass (V4.14): one inset contour per outer loop per
  // level. The contour length is the generator's
  // offsetLoop(loop, -toolR, { join: "round" }) length, priced
  // from the classifier's (contour_sharp, contour_round,
  // contour_arcs) triple (V4.24 facing contour-shrink + V4.14
  // facing corner wedge): perim − d·sharp + d·round, minus d·θ
  // per surviving arc (d < r) and minus the miter term per
  // vanished arc (d ≥ r — the arc drops and its neighbours
  // miter, so the contraction is 2·tan(θ/2)·d minus the add-back
  // (2·tan(θ/2)−θ)·r, continuous at d = r), plus the vanished-arc
  // swing growth per vanished arc with d ≤ 2r (v426p02facing:
  // the generator detours around the arc centre on radius
  // ρ = d−r, sweep 2π−θ, lines ρ·tan(θ/2) past the miter each
  // side — growth ρ·(2·tan(θ/2)+2π−θ), continuous at d = r;
  // past 2r the swing would exit the corner square and the
  // miter stands, priced as before. The swing term is per-arc
  // (v426swingprice, p02facing §4.2): the generator emits the
  // swing only where its gouge guard passes — a corner
  // shadowed by a nearby wall keeps its miter (a 40x11 rounded
  // rect's r=4 corners: the guard flips at d ~4.525, so EM9.53
  // flies the miter while the unconditional growth over-priced
  // 20.54 mm per level). A contour_arcs entry may carry a
  // third element, the swing dMax, and a fourth, the swing
  // dMin (v426swingnontangent: the generator's full emission
  // geometry — natural ends on the rho circle, miter on both
  // offset neighbour segs, neighbour survival — refuses some
  // arcs at every radius, e.g. a 5deg-kinked neighbour, and a
  // small kink refuses below dMin while emitting above it;
  // contourFactors scans+bisects the emission predicate
  // itself — the contour_round_joins pattern); the growth is
  // charged only when dMin ≤ toolR ≤ dMax. An absent third
  // element is a free arc (swings throughout (r, 2r], exact) or
  // a layer predating the field (the unconditional price).
  // The round term is
  // the corner-arc price: at a convex line-line junction the
  // round join runs the two offset lines past the miter point
  // to the walls (the stubs, 2·tan(θ/2)·d) plus the arc (θ·d),
  // so it is longer than the miter by (θ + 2·tan(θ/2))·d. The
  // pair is what makes the vanish exact — a single factor cannot
  // carry it, because the factor is tool-dependent (kookabus
  // P01: r=3 arcs vanish at EM12.70, factor 7.189; the same arcs
  // survive at EM6.35, factor 2π). Concave arcs (θ < 0) never
  // vanish — their offset radius grows — so they price the
  // survive branch only (never compute 2·tan(θ/2)−θ for them:
  // tan(−π/2) explodes; the concave form is approximate —
  // a synthetic concave bite reads −0.158/−0.527/−1.017 mm
  // at d=1/2/3, a known limitation, filed as a follow-up).
  // A convex arc of sweep θ ≥ π (semicircle+) pinches when it
  // vanishes (2·tan(π/2) is unbounded) — offsetLoop returns
  // null there, so the contour is priced 0, not the miter.
  // The round term is per-junction (V4.14 follow-up (a)):
  // the generator emits the join arc only where its gouge
  // guard passes AND the miter stands off the vertex — a corner
  // shadowed by a nearby wall keeps its miter (kookabus P02's
  // 4 mm notch: both joins refused at d ≥ 2.025, so the scalar
  // round sum over-prices the plan by 22.674 mm per level at
  // d=3.175). `contour_round_joins` carries [θ, dMax] per
  // convex line-line junction (dMax the largest tool radius at
  // which the generator emits the join there); the junction's
  // term is charged only when toolR ≤ dMax. The second half of
  // the emission rule is the generator's far-miter condition
  // (offsetLoopRaw: the join clears only when
  // dist(miter, vertex) > |d| + 0.01 — the miter sits
  // d/cos(θ/2) from the vertex, so the condition is
  // d·(sec(θ/2) − 1) > 0.01): at a shallow corner (θ < ~9° at
  // d=3.175) the miter is kept even though the guard passes.
  // Absent contour_round_joins (a layer predating the field)
  // falls back to the scalar contour_round — the unconditional
  // price. Absent contour_sharp (a layer predating the fields)
  // falls back to the old 2π form. Kink joins (v426kinkstub,
  // miterkinkprice §4.1): at a convex kink junction next to a
  // surviving arc the generator can fly the round-join detour
  // (stubs + join arc) instead of meeting at the offset
  // curves' intersection the sharp sum prices — longer by
  // toolR·(δ + 2·tan(δ/2)) per junction, the round-join term.
  // Emission is a window in tool radius (the intersection
  // must stand off the vertex by more than toolR + 0.01, and
  // the join arc must pass the gouge guard — an r4 arc kinked
  // 8° both sides detours at toolR 3/3.5, +1.68/+1.96
  // mm/level, but not at 2.5 or 3.9), so
  // `contour_kink_joins` carries [δ, dMin, dMax] per emitting
  // junction (contourFactors bisects the window on the
  // generator's own predicate) and the term is charged only
  // inside the window. Absent field prices the miter
  // baseline — the old under-price.
  let contourLen: number;
  // Degenerate contour factors (v426sharpcensus) price the
  // absent-field fallback, never the exploded/clamped/NaN
  // contour: implausible sharp, implausible scalar round when
  // it is the charged form (no joins list), or an implausible
  // arc entry. Charged join/kink terms are checked in their
  // loops below (gated-off terms are not charged and do not
  // trigger the fallback).
  const contourLoops = loopCount(layer);
  // Arc aggregate consistency (see plausibleArcAggregate):
  // round evidence from the joins when they are the charged
  // form — each join term capped at the plausible-join bound
  // so a bogus theta cannot inflate the evidence — else the
  // scalar round.
  const arcRoundEvidence = Array.isArray(e.contour_round_joins)
    ? e.contour_round_joins.reduce(
        (s, entry) => {
          const theta = Array.isArray(entry) ? entry[0] : Number.NaN;
          return (
            s +
            (Number.isFinite(theta) && theta >= 0 && theta < Math.PI
              ? Math.min(theta + 2 * Math.tan(theta / 2), 1000)
              : 0)
          );
        },
        0,
      )
    : (e.contour_round ?? 0);
  const degenerateFactors =
    e.contour_sharp !== undefined &&
    (!plausibleSharp(e.contour_sharp, contourLoops) ||
      (e.contour_round_joins === undefined &&
        e.contour_round !== undefined &&
        !plausibleRound(e.contour_round, contourLoops)) ||
      !plausibleTupleList(e.contour_arcs) ||
      !plausibleTupleList(e.contour_round_joins) ||
      !plausibleTupleList(e.contour_kink_joins) ||
      !(e.contour_arcs ?? []).every(([theta, r]) => plausibleArc(theta, r)) ||
      !plausibleArcAggregate(
        (e.contour_arcs ?? []).reduce((s, [theta]) => s + theta, 0),
        (e.contour_arcs ?? []).length,
        e.contour_sharp,
        arcRoundEvidence,
        contourLoops,
      ));
  if (e.contour_sharp === undefined || degenerateFactors) {
    contourLen = Math.max(0, perim - 2 * Math.PI * toolR);
  } else {
    // Per-junction round price (V4.14 follow-up (a)): the
    // scalar contour_round prices every join unconditionally;
    // the list charges only the joins the generator emits.
    let round = e.contour_round ?? 0;
    let degenerateTerm = false;
    const joins = e.contour_round_joins;
    if (joins !== undefined) {
      round = 0;
      // Aggregate guard (v426roundjoinagg, inwardkinkagg
      // §4.3): per-entry plausibleJoinTerm alone let 600 x
      // [1.571, 9999] price 243.224 against a miter of
      // 16.439. The scalar contour_round is the sum of
      // theta + 2*tan(theta/2) over ALL convex line-line
      // junctions — exactly the junctions the joins list
      // carries (contourFactors accumulates both in the
      // same walk; the merge sums the scalar and
      // concatenates the joins) — so the charged subset
      // can never exceed the scalar beyond 3-dp rounding
      // drift. Theta and scalar both round to 3 dp and the
      // drift scales with the term derivative
      // 1 + sec^2(theta/2) (the 30-tooth sawtooth, round
      // 1298.592, drifts 3.923 on rounded thetas), so the
      // tolerance accumulates per charged join. A plain
      // 1000/loop term cap is not the bound — that
      // sawtooth legitimately charges past 1000 at small
      // tool radii with the scalar carrying the sum — the
      // cap is only the secondary bound when no usable
      // scalar is carried (absent / NaN / negative;
      // classifier records always carry it). A finite
      // scalar, however large, is the consistency bound:
      // a consistently inflated scalar stands as the
      // serrated/comb form it is indistinguishable from.
      // Gated-off joins are not charged and do not trigger.
      let roundTol = 0.001 * Math.max(1, contourLoops);
      for (const [theta, dMax] of joins) {
        if (toolR <= dMax && toolR * (1 / Math.cos(theta / 2) - 1) > 0.01) {
          if (!plausibleJoinTerm(theta)) degenerateTerm = true;
          round += theta + 2 * Math.tan(theta / 2);
          const cosHalf = Math.cos(theta / 2);
          roundTol += 0.001 * (1 + 1 / (cosHalf * cosHalf));
        }
      }
      const scalar = e.contour_round;
      const bound =
        typeof scalar === "number" && Number.isFinite(scalar) && scalar >= 0
          ? scalar + roundTol
          : DEGENERATE_CONTOUR_SHARP_CAP * Math.max(1, contourLoops);
      if (round > bound) degenerateTerm = true;
    }
    contourLen = perim - toolR * e.contour_sharp + toolR * round;
    // Kink-join stubs (v426kinkstub, see above): the detour
    // term per junction whose emission window contains toolR.
    // Window edges guard only when the record charges
    // (v426kinkwindowinward, the inward twin of the outward
    // kink-window guard): a charged form must carry numeric
    // finite edges with 0 <= dMin (zero is the hand form)
    // and dMax <= 9999 (the never-refuses sentinel), and a
    // delta of 0 (hairline, rounds to 0.000) or a plausible
    // join term, else the absent-sharp fallback prices.
    // Gated-off windows (NaN/inverted/excluding/short) keep
    // the miter price. A malformed field (non-array, incl.
    // null) or entry (non-array) prices the fallback, never
    // throws or charges by coercion.
    // Aggregate guard (v426inwardkinkagg): per-entry
    // plausibility does not bound the sum — 600 x
    // [0.14,0,9999] (term sum 168, under the 1000 cap)
    // priced 34.234 vs miter 16.439 with no arcs to carry
    // the junctions. A kink junction sits next to an arc,
    // so a classifier record carries at most 2 kink
    // junctions per contour_arcs entry (merged records
    // concat both lists); the charged count must stay
    // within 2*arcs + 2/loop (pair-per-loop slack keeps
    // the single/pair hand form byte-identical), and the
    // charged term sum within 1000/loop, mirroring
    // kinkjoinbogus's outward excess cap. Bogus aggregate
    // prices the absent-sharp fallback via degenerateTerm;
    // gated-off entries are not charged and do not trigger.
    const kinkJoins = e.contour_kink_joins;
    if (kinkJoins !== undefined && !Array.isArray(kinkJoins)) {
      degenerateTerm = true;
    }
    let kinkCharged = 0;
    let kinkTermSum = 0;
    for (const entry of Array.isArray(kinkJoins) ? kinkJoins : []) {
      if (!Array.isArray(entry)) {
        degenerateTerm = true;
        continue;
      }
      const [delta, dMin, dMax] = entry;
      if (toolR >= dMin && toolR <= dMax) {
        if (
          !(delta === 0 || plausibleJoinTerm(delta)) ||
          typeof dMin !== "number" ||
          typeof dMax !== "number" ||
          !Number.isFinite(dMin) ||
          !Number.isFinite(dMax) ||
          dMin < 0 ||
          dMax > 9999
        ) {
          degenerateTerm = true;
        } else {
          kinkCharged++;
          kinkTermSum += delta + 2 * Math.tan(delta / 2);
          contourLen += toolR * (delta + 2 * Math.tan(delta / 2));
        }
      }
    }
    if (
      kinkCharged > 2 * (e.contour_arcs?.length ?? 0) + 2 * contourLoops ||
      kinkTermSum > DEGENERATE_CONTOUR_SHARP_CAP * contourLoops
    ) {
      degenerateTerm = true;
    }
    let pinched = false;
    for (const [theta, r, swingDMax, swingDMin] of e.contour_arcs ?? []) {
      if (theta < 0) {
        contourLen -= toolR * theta;
        continue;
      }
      if (toolR < r) {
        contourLen -= toolR * theta;
        continue;
      }
      if (theta >= Math.PI) {
        pinched = true;
        break;
      }
      const miter = 2 * Math.tan(theta / 2);
      contourLen -= toolR * miter - (miter - theta) * r;
      // Vanished-arc swing (v426p02facing, see above), gated
      // on the per-arc swing interval when carried
      // (v426swingprice dMax, v426swingnontangent dMin).
      if (
        toolR <= 2 * r &&
        (swingDMax === undefined || toolR <= swingDMax) &&
        (swingDMin === undefined || toolR >= swingDMin)
      ) {
        contourLen += (toolR - r) * (miter + 2 * Math.PI - theta);
      }
    }
    // Sharp-side vanish (V4.24 facing-vanish): when the tool
    // diameter reaches the outline's shortest side, the inset
    // has zero area — offsetLoop returns null — but perim −
    // d·sharp stays positive (P07 20×12 at d=6.35 prices 13.2 mm
    // the generator never emits). The θ≥π pinch above is the
    // arc-side test; this is the sharp-side test. The shortest
    // side is the classifier's min_width_mm (min bbox side on
    // facing/profile ests), falling back to the bbox min side
    // when the field is absent. At 2d == min_width the inset is
    // a degenerate line (zero area), so the test is >=. The bound
    // is geometric, not sharp-specific (inradius <= min bbox
    // side / 2, so no outline survives 2d >= min side), but the
    // test lives here, on the sharp sum — the 2π fallback shares
    // the hole pre-existing (out of scope).
    const minSide = plausibleMinWidth(e.min_width_mm)
      ? e.min_width_mm
      : bbox
        ? Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1])
        : undefined;
    const vanished = minSide !== undefined && 2 * toolR >= minSide;
    contourLen = degenerateTerm
      ? Math.max(0, perim - 2 * Math.PI * toolR)
      : pinched || vanished
        ? 0
        : Math.max(0, contourLen);
  }
  // Inward channel vanish (v426islandchannelrecord,
  // nonrecttrimrecord §4.5): a channel/tab neck narrower
  // than 2*toolR pinches offsetLoop(outline, -toolR,
  // {join:"round"}) to null whole — the generator flies
  // raster only (contour_offset_vanished) while the
  // factor price charged the full contour (tab4
  // 259.949 mm at toolR 3.175). contour_inward_max_mm is
  // the classifier's proven-null threshold (the island
  // contour_max_mm form mirrored inward); at/above it
  // no contour and no contour entry price. Absent or
  // hostile (non-finite / non-positive) prices as today.
  const inwardMax = e.contour_inward_max_mm;
  if (
    typeof inwardMax === "number" && Number.isFinite(inwardMax) &&
    inwardMax > 0 && toolR >= inwardMax
  ) {
    contourLen = 0;
  }
  const hasContour = contourLen > 0 ? 1 : 0;
  // Raster cutting: exact flown run-length sum with
  // outlines (v426facingrasterexactlen), else candidate x
  // meanRun model byte-identical. Entries: flown line
  // count (v426facinglinecount) + contour.
  const inset = Math.max(0, area - perim * toolR + Math.PI * toolR * toolR);
  const meanRun = h > 2 * toolR ? inset / (h - 2 * toolR) : 0;
  const rasterLen = facingFlownRasterLength(e, toolR, stepover) ?? nLines * meanRun;
  // Entries union (linecount + perouterentry + connectfeed):
  // flown runs + max(hasContour, surviving contours) minus
  // connectSafe passes (a pass feeds at depth between runs,
  // saving one re-entry and adding its connect length at
  // feed below; zero passes on every legit form), floored
  // at one entry when any run/contour flies; no/bogus
  // outlines keep candidate lines + contour.
  const flown = facingFlownEntries(e, toolR, stepover);
  const connect = facingConnectFeed(e, toolR, stepover);
  const connectPasses = connect?.passes ?? 0;
  const connectLen = connect?.connectLen ?? 0;
  const baseEntries = flown === null
    ? entryLines + hasContour
    : flown.runs + Math.max(hasContour, flown.contours);
  const entries = Math.max(baseEntries > 0 ? 1 : 0, baseEntries - connectPasses);
  if (entries <= 0) return 0;
  // Cutting feed: raster runs + contour, every level. Both are
  // FLAT at levelZ (the entry plunge to levelZ is priced below),
  // so the horizontal length is exact — no ramp hypot here
  // (v426ramphoriz decision: the capramp3d census listed the
  // facing contour as a horizontal ramp term; it is not one).
  const cutT = (n * (rasterLen + contourLen + connectLen)) / feed;
  // Plunge feeds: one entry per run + surviving contour per
  // level (less connectSafe passes), each a feed of (facing
  // clearance + cumDrop) at plunge rate.
  let plungeLen = 0;
  for (const c of cumDrops) plungeLen += entries * (FACING_CLEARANCE_MM + c);
  const plungeT = plungeLen / plunge;
  // Rapids: per entry a vertical retract to clearance, plus the
  // final retract per level; horizontal traverses at clearance
  // between entries (~stepover, except the contour-to-first-line
  // traverse ~h-2*toolR) plus the nominal approach per level.
  let rapidLen = 0;
  for (const c of cumDrops) {
    rapidLen += (entries + 1) * (FACING_CLEARANCE_MM + c);
    rapidLen +=
      APPROACH_MM +
      // Traverse between raster lines stays inside the bbox
      // height (v426esthostiletools): a stepover wider than
      // h leaves only the boundary lines, whose traverse is
      // h - 2*toolR, not stepover — uncapped, stepover 1e9
      // invented 40000027.7 s of rapid. Legit stepover
      // (40% of a dia that fits the outline) is below h.
      (hasContour
        ? (entries - 2) * Math.min(stepover, h) + (h - 2 * toolR)
        : (entries - 1) * Math.min(stepover, h));
  }
  const rapidT = rapidLen / RAPID_MM_S;
  return Math.max(0, cutT + plungeT + rapidT);
}

/** Validated multi-loop loop_rings records
 * (v426ramphorizmultiloop): the per-loop split itself landed
 * as v426rampring0, but the records were trusted on length
 * alone, so a stored/hand-written set that is not this
 * layer's geometry priced the ramp, tail, and entry terms
 * for loops the layer does not have (perim 10000x2 on two
 * 30x12 slots read 700.640 s vs the 30.861 merged form;
 * non-finite perim read NaN/Infinity; null or notch-less
 * records threw). The classifier merge sums perimeter_mm
 * across loops and concatenates one record per loop, both
 * rounded to 3 dp, so a genuine set's perim_mm values are
 * finite, non-negative, and sum to the merged perimeter
 * within rounding (0.001/loop + 0.001); collapse_mm is a
 * finite non-negative bisection (9999 cap), notches is an
 * array of finite width/mouth records, and start_mm, when
 * present, is a finite pair. Shrink is deliberately NOT
 * validated here: shrinkFactor already prices degenerate /
 * non-finite shrink as Steiner per loop (v426shrinkguard),
 * and a hairpin loop's genuine shrink is ~7e15. Anything
 * else is not this layer's records — every consumer falls
 * back to the merged form, byte-identical to absent. */
function pocketLoopRings(layer: PlanInputLayer, contours: number): LoopRingFit[] | null {
  const rings = layer.est.loop_rings;
  if (!Array.isArray(rings) || rings.length !== contours || contours <= 1) return null;
  const perim = layer.est.perimeter_mm;
  if (typeof perim !== "number" || !Number.isFinite(perim) || perim < 0) return null;
  let perimSum = 0;
  for (const r of rings) {
    if (r === null || typeof r !== "object") return null;
    if (typeof r.perim_mm !== "number" || !Number.isFinite(r.perim_mm) || r.perim_mm < 0) return null;
    if (!plausibleCollapse(r.collapse_mm)) return null;
    if (!Array.isArray(r.notches)) return null;
    for (const n of r.notches) {
      if (!isRecord(n)) return null;
      if (!Number.isFinite(n.width_mm) || n.width_mm < 0) return null;
      if (!Number.isFinite(n.mouth_mm) || n.mouth_mm < 0) return null;
    }
    // Start inside the sheet caps (v426nestedconsumerguard):
    // a finite-but-hostile start priced 6.0e7 s of inter-loop
    // rapids; implausible records price the merged form.
    if (r.start_mm !== undefined && !plausibleRecordPoint(r.start_mm)) return null;
    perimSum += r.perim_mm;
  }
  if (Math.abs(perimSum - perim) > 0.001 * contours + 0.001) return null;
  // Shrink distribution gate (v426ramphorizshrinkdist)
  // composed inside this validation: bogus shrink_i /
  // sum-inconsistent records price as absent everywhere
  // this reader routes (ramp, tail, entry, starts).
  if (!loopRingsShrinkOk(layer, contours)) return null;
  return rings;
}

/** Per-loop filled trim deviations for the aggregate slot
 * march (v426filledmultiloopmarch, filledtrimknots §4.2):
 * the filled branch is single-contour, so a merged layer's
 * ledge-filled loops march in the slot aggregate at the
 * linear filled length even when the filled outline trims
 * (spike+slot P(3.175) 174.635 vs linear 54.417; tab+slot
 * P(6.35) 150.713 vs 189.200). The aggregate march is a
 * calibrated bundle on the raw merged perimeter
 * (ring0LoopLens: phantom lengths compensate unpriced
 * filled-run flats), so this returns only the deviation the
 * bundle never priced, per loop: P_i(d) - max(0, pFilled_i
 * - shrink_i*d), from the loop's filled_trim_events record
 * for the set this tool fills (greatest min_dia_mm <= dia,
 * perim_mm matching the consumer's pFilled_i within 0.05 —
 * the set-identity check; knots measured on the filled
 * loop, never raw-outline knots). Complete loop_rings only
 * (pocketLoopRings); a filled loop without the field is
 * measured-linear / pre-field (deviation 0, conditional
 * emission), an unfilled loop never reads it. Any hostile
 * record on a filled loop (bounded count, finite fields,
 * knot d strictly increasing in (0, 25], contour within
 * [0, perim + 2.5], |slope| <= 10000, segment landing
 * consistency — the filledtrimknots consumer bounds) keeps
 * the WHOLE aggregate linear: null, byte-identical. Null
 * also when no filled loop carries knots. Before the first
 * knot the linear form stands (deviation 0); past the last,
 * its slope extrapolates, clamped to [0, pFilled + 2.5]. */
function filledMultiLoopDeltas(
  layer: PlanInputLayer,
  contours: number,
  toolR: number,
  d: number,
): number[] | null {
  const rings = pocketLoopRings(layer, contours);
  if (rings === null || !Number.isFinite(d) || d < 0) return null;
  const dia = 2 * toolR;
  const deltas = rings.map(() => 0);
  let any = false;
  for (let i = 0; i < rings.length; i++) {
    const r = rings[i]!;
    const ledges = r.notches.filter((n) => isLedgeNotch(n, toolR));
    if (ledges.length === 0) continue;
    const records: FilledTrimRecord[] | undefined = r.filled_trim_events;
    if (records === undefined) continue;
    if (!Array.isArray(records) || records.length === 0 || records.length > 16) {
      return null;
    }
    const pFilled =
      r.perim_mm - ledges.reduce((s, n) => s + (n.orig_mm - n.mouth_mm), 0);
    if (!Number.isFinite(pFilled) || pFilled <= 0) return null;
    let picked: FilledTrimRecord | null = null;
    for (const rec of records) {
      if (
        !rec || typeof rec !== "object" ||
        !Number.isFinite(rec.min_dia_mm) || rec.min_dia_mm <= 0 ||
        rec.min_dia_mm > 1000 ||
        !plausibleRecordPerim(rec.perim_mm) ||
        !Array.isArray(rec.events) || rec.events.length > 64
      ) return null;
      let prevD = 0;
      for (let j = 0; j < rec.events.length; j++) {
        const ev = rec.events[j]!;
        if (!Array.isArray(ev) || ev.length !== 3) return null;
        const [kd, kc, ks] = ev;
        if (
          !Number.isFinite(kd) || !Number.isFinite(kc) || !Number.isFinite(ks) ||
          kd <= prevD || kd > 25 || kc < 0 || kc > rec.perim_mm + 2.5 ||
          Math.abs(ks) > 10000
        ) return null;
        const nxt = rec.events[j + 1];
        if (nxt && Math.abs(kc + ks * (nxt[0] - kd) - nxt[1]) > 0.1 + Math.abs(ks) * 0.001) {
          return null;
        }
        prevD = kd;
      }
      if (rec.min_dia_mm <= dia + 1e-9 && (!picked || rec.min_dia_mm > picked.min_dia_mm)) {
        picked = rec;
      }
    }
    if (!picked || picked.events.length === 0) continue;
    if (Math.abs(picked.perim_mm - pFilled) > 0.05) return null;
    const shrink = shrinkFactor(r.shrink);
    const linear = pFilled - shrink * d;
    const evs = picked.events;
    let contour: number;
    if (d <= evs[0]![0]) {
      contour = d === evs[0]![0] ? evs[0]![1] : linear;
    } else {
      let j = evs.length - 1;
      while (j > 0 && evs[j]![0] > d) j--;
      contour = evs[j]![1] + evs[j]![2] * (d - evs[j]![0]);
    }
    if (!Number.isFinite(contour)) return null;
    contour = Math.max(0, Math.min(pFilled + 2.5, contour));
    deltas[i] = contour - Math.max(0, linear);
    any = true;
  }
  return any ? deltas : null;
}

/** Clearance entries per level for a multi-loop pocket (V4.24
 * entry-count fix, kookabus D0.60): the generator enters once
 * per CUTTING loop per level — one entry per loop whose filled
 * outline forms a ring — not once per contour. A loop cuts iff
 * its raw outline forms a ring at the plan's wall offset
 * (collapse_mm > genWallOff, the ringfit skip test) OR it is
 * filled (a ledge notch for this tool — the filled outline
 * forms a ring where the raw outline collapses; D0.60 loop 4:
 * collapse 0.165 ≤ 0.191 but filled, and the generator cuts
 * it). The ledge test is the estimator's existing one, identical
 * to fillNarrowSlots' criterion (width < 2*toolR and mouth ≤
 * 2*toolR). Each cutting loop contributes exactly 1 entry: an
 * unfilled loop feeds between its consecutive rings at depth,
 * and a filled loop's runs are one per loop on every measured
 * layer (D0.60: 9 cutting loops, 9 entries/level, verified
 * against the generated toolpaths entry-for-entry). A filled
 * loop with 2+ runs would be under-counted — no live instance
 * in the corpus; filed, not built here. Applies only when
 * loop_rings is present, one record per loop, and contours > 1
 * (the ringfit guard pattern): single-loop layers keep entries
 * == contours == 1, byte-identical behaviour. A 0 count falls
 * back to contours — never price zero entries on a layer that
 * cuts (the merged no-ring guard's mixed-layer limitation).
 * Shared with the start_mm horizontal pricing below so the
 * entry count and the start list can never disagree about
 * which loops cut.
 * Exact-degeneracy band (v426loopringscollapse, decision
 * record — no threshold change): the skip is non-monotonic in
 * collapse_mm. At exact degeneracy (inradius/min-width ==
 * genWallOff: tri side 11, square/rect width 6.35 at EM6.35)
 * collapse reads genWallOff+0.018..0.026, so the loop prices
 * an entry per level plus its ring-0 tail (3.640 s nominal /
 * 12.640 s with starts 100 mm apart at depth 8; rect
 * 6.35x20 4.550 / 13.550 s with its 27.300 mm tail) while
 * pocketRings flies no ring. Flown loops bracket it on both
 * sides at LOWER and HIGHER collapse (tri 10.99 collapse
 * 3.190 flown, tri 11.001 collapse 3.193 — identical to the
 * skipped tri 11 — flown; sq 6.351 collapse 3.201, identical
 * to the skipped sq 6.35, flown), and a contour-length
 * signal cannot separate them either (rect 6.35x20
 * perim/shrink 6.588). Widening the skip to genWallOff+0.026
 * would skip those flown brackets and under-price each by
 * the same entry term, breaking the ceil/err-toward-charging
 * convention (loopCollapseMm doc, offset.ts). Below the band
 * the skip is exact (collapse <= genWallOff <=> no ring in
 * every sweep, allowance/overcut genWallOff included). The
 * bound stands pinned in est_pocket_loop_rings_collapse.test.ts;
 * a fix needs a generator-side degeneracy ring or a record
 * field distinguishing the exact point, not a threshold. */
function pocketCuttingRings(
  layer: PlanInputLayer,
  toolR: number,
  genWallOff: number,
  contours: number,
): LoopRingFit[] | null {
  const rings = pocketLoopRings(layer, contours);
  if (rings === null) return null;
  return rings.filter((r) => {
    const filled = ringFilled(r, toolR);
    return r.collapse_mm > genWallOff || bandFormsAt(r.collapse_bands_mm, genWallOff) || filled;
  });
}

function pocketEntryCount(
  layer: PlanInputLayer,
  toolR: number,
  genWallOff: number,
  contours: number,
): number {
  const cutting = pocketCuttingRings(layer, toolR, genWallOff, contours);
  if (cutting === null) return contours;
  return cutting.length > 0 ? cutting.length : contours;
}

/** Collapse cap on the slot/else ring count
 * (v426slotcollapsecap, signednotchouter §4.3): the two
 * ring-count bounds (slot min_width/2, else bbox-half)
 * never read loop_rings collapse_mm, so a pinch-collapse
 * outline priced rings at offsets past collapse where
 * offsetLoop returns null and pocketRings stops (tri-notch
 * parent EM3.175: 7 rings priced, 2 flown, 48.525 vs
 * capped 30.496; slot-pinch 60x12: 4 vs 1, 77.288 ->
 * 30.167). The island child ring set already caps this way
 * (v426islandcollapse). Cap = rings k with
 * genWallOff + k*pitch < max collapse_mm over the layer's
 * loops, ceil-eps as the existing count forms (a ring at
 * d == collapse does not form); genWallOff is the
 * generator's wall offset, so allowance/overcut move the
 * cap with the flown rings even though the slot arm's ring
 * LENGTHS stay toolR-based (their filed blindness). Max,
 * not min: the merged length bundle prices every loop per
 * ring, so the count runs until the last loop dies — rings
 * past a dead loop's own collapse still price its merged
 * share (filed residual; per-loop lengths are the fix).
 * A ledge notch on any loop exempts the layer: the
 * generator fills it and the filled outline rings past the
 * raw collapse (the pocketCuttingRings filled test).
 * Records must be this layer's geometry — one per contour
 * (single-loop included, unlike pocketLoopRings), perim
 * sum matching the merged perimeter within 3dp rounding,
 * finite collapse in [0, 9999], finite notch records;
 * absent/hostile/mismatched records and a never-collapses
 * (9999) loop return null and price as today. The caller
 * floors at 1 ring: collapse at/below genWallOff (flown
 * zero rings) still prices ring 0 plus entries/tail — the
 * whole-est no-ring skip for a validated single loop is a
 * filed residual, not this cap. */
function collapseRingCap(
  layer: PlanInputLayer,
  contours: number,
  toolR: number,
  genWallOff: number,
  pitch: number,
): number | null {
  if (!(pitch > 0) || !Number.isFinite(pitch) || !Number.isFinite(genWallOff)) return null;
  const rings = layer.est.loop_rings;
  if (!Array.isArray(rings) || rings.length !== contours || contours < 1) return null;
  const perim = layer.est.perimeter_mm;
  if (typeof perim !== "number" || !Number.isFinite(perim) || perim < 0) return null;
  let perimSum = 0;
  let maxCollapse = 0;
  for (const r of rings) {
    if (r === null || typeof r !== "object") return null;
    if (typeof r.perim_mm !== "number" || !Number.isFinite(r.perim_mm) || r.perim_mm < 0) return null;
    if (
      typeof r.collapse_mm !== "number" ||
      !Number.isFinite(r.collapse_mm) ||
      r.collapse_mm < 0 ||
      r.collapse_mm > 9999
    ) {
      return null;
    }
    if (!Array.isArray(r.notches)) return null;
    for (const n of r.notches) {
      if (n === null || typeof n !== "object") return null;
      if (!Number.isFinite(n.width_mm) || !Number.isFinite(n.mouth_mm)) return null;
      if (isLedgeNotch(n, toolR)) return null;
    }
    perimSum += r.perim_mm;
    if (r.collapse_mm > maxCollapse) maxCollapse = r.collapse_mm;
  }
  if (Math.abs(perimSum - perim) > 0.001 * contours + 0.001) return null;
  if (maxCollapse >= 9999) return null;
  return Math.ceil((maxCollapse - genWallOff) / pitch - 1e-9);
}

/** Per-loop ring-0 lengths for the ramp term (v426rampring0,
 * ramphoriz §4.1): each cutting loop ramps its OWN ring 0 per
 * level (buildPocket contourMoves(prevZ, levelZ) per outer
 * loop), so the ramp is sum_i hypot(len_i, drop), not
 * hypot(sum_i len_i, drop) — the merged perim/shrink sums
 * understated it on every multi-loop slot. Where the
 * classifier emitted one loop_rings record per loop
 * (contours > 1, the tail/entry-count guard), len_i is the
 * loop's own perim_i - shrink_i * offset at the SAME offset
 * the branch priced the merged length at (slot and else:
 * genWallOff, v426slotovercut),
 * so the split is the only change — sum_i len_i == mergedLen
 * wherever no length clamps. Every loop stays in the sum,
 * skipped and filled included: the slot cut term is a merged
 * bundle (ring k>=1 lengths and the MRR area likewise charge
 * every loop, and no filled-run flat is priced), so dropping
 * a skipped loop's ramp alone breaks the bundle's calibration
 * — measured on kookabus D0.60 (slot branch, 11 loops, 2
 * skipped): exclusion moved the entry 1034.8 -> 1031.9 s,
 * away from motion 1038.272, because the phantom ramp was
 * compensating the unpriced filled-run flats; the pure split
 * moves it ~+0.015 s. Pricing skipped/filled loops exactly is
 * the filed residual, not this split. Absent/mismatched
 * records, or a single-loop layer (merged == per-loop), fall
 * back to the merged length as one term. */
/** Per-loop shrink distribution proof (v426ramphorizshrinkdist,
 * ramphorizmultiloop §4): the ramp split and the bottom tail
 * read shrink_i per loop, so the distribution must be one the
 * classifier could have emitted. loopShrink is abs-valued and
 * finite, so every shrink_i is a finite number >= 0 (a
 * negative/non-finite record is bogus even when the sum is
 * preserved — Steiner substitution for it would break the
 * sum). The merge sums shrink across loops at 3 dp per record,
 * so when every shrink_i is plausible (<= 1000, the
 * shrinkFactor cap) and the merged shrink is plausible, the
 * record sum matches the merged value within 3 dp rounding —
 * a plausible-sum mismatch (0+0 or 100+100 against merged 16)
 * is proof the records are bogus and the merged form prices.
 * A degenerate shrink_i (> 1000, the hairpin class) exempts
 * the sum check: shrinkFactor prices it Steiner per loop by
 * design (shrinkguard), and a genuine hairpin's merged shrink
 * is itself degenerate. An absent/degenerate merged shrink
 * likewise exempts the sum (the estProfile/estFinish guard
 * pattern; the classifier emits merged shrink alongside the
 * records, so this is stored/hand-written ests only). A
 * sum-preserving plausible-but-wrong split (16+0 vs true 8+8)
 * passes — indistinguishable from genuine unequal loops, the
 * filed bound (battery_v426ramphorizshrinkdist §4). */
function loopRingsShrinkOk(layer: PlanInputLayer, contours: number): boolean {
  const rings = layer.est.loop_rings;
  if (rings === undefined || rings.length !== contours || contours <= 1) return false;
  let sum = 0;
  let degenerate = false;
  for (const r of rings) {
    if (
      r === null ||
      typeof r !== "object" ||
      typeof r.shrink !== "number" ||
      !Number.isFinite(r.shrink) ||
      r.shrink < 0
    ) {
      return false;
    }
    sum += r.shrink;
    if (r.shrink > 1000) degenerate = true;
  }
  const merged = layer.est.shrink;
  if (degenerate || merged === undefined || !plausibleShrink(merged, contours)) return true;
  return Math.abs(sum - merged) <= 0.0015 * contours + 0.001;
}

function ring0LoopLens(
  layer: PlanInputLayer,
  contours: number,
  offset: number,
  mergedLen: number,
): number[] {
  const rings = pocketLoopRings(layer, contours);
  if (rings === null) {
    return [mergedLen];
  }
  return rings.map((r) => Math.max(0.0, loopContourLen(r.perim_mm, r.shrink, offset, r.trim_events, r.tip_arcs)));
}

/** Step-edge rescue of a vanishing loop, sibling evidence
 * (v426pocketvanishsibling, vanishstepedge §4.2/§4.3): the
 * F13 step overcut flies an offset ring on a whole-arc
 * vanishing loop surrounded by a deeper annulus (circle r3
 * at EM6.35 flies the offset-0 ring, length = perim), so a
 * vanish drop (estPocket rough guards, estFinish child
 * collapse) must not fire when a qualifying sibling can
 * share the loop's boundary. Qualifying mirrors the
 * generator's deeperFor: same part, a profile, or a pocket
 * with a strictly lower floor_z (both floors known).
 * Rescue is priced only on positive evidence: siblings
 * undefined (not threaded — hand/stored calls) never
 * guards, byte-identical to before (the leadInTotalMm
 * precedent); production call sites thread the layer set.
 * A qualifying sibling with no valid bbox guards (its
 * boundary could be anywhere); otherwise its bbox must
 * touch/overlap/contain the loop bbox (no loop bbox
 * guards). Two exemptions, the estFinish clip guard's: the
 * loop's own deeper layer (bbox equal + loop_count 1 +
 * perim/shrink identity — the march exits it, generator
 * flies 0) and an outline profile strictly containing the
 * merged bbox (the part outline, not a step edge). The
 * guarded price is the offset-0 bound (ring length at most
 * perim): exact for the full-extent circle, phantom cap
 * for rect/polygon forms the records cannot distinguish. */
function vanishStepRescuePossible(
  layer: PlanInputLayer,
  siblings: PlanInputLayer[] | undefined,
  loopBb: [number, number, number, number] | null,
  identity: { perim?: number; shrink?: number } | undefined,
  mergedBb: [number, number, number, number] | null,
): boolean {
  if (siblings === undefined) return false;
  const TOL = 0.01; // bbox 3 dp rounding + shared-wall slack
  return siblings.some((other) => {
    if (other.layer === layer.layer) return false;
    if ((other.part ?? null) !== (layer.part ?? null)) return false;
    const qualifying =
      other.operation === "profile" ||
      (other.operation === "pocket" &&
        other.floor_z != null && layer.floor_z != null &&
        Number.isFinite(other.floor_z) && Number.isFinite(layer.floor_z) &&
        other.floor_z < layer.floor_z);
    if (!qualifying) return false;
    const sb = other.est.bbox_mm;
    if (!plausibleRecordBox(sb)) return true;
    if (loopBb !== null && identity !== undefined && other.operation === "pocket") {
      const oe = other.est;
      const match = (a: number | undefined, b: number | undefined): boolean =>
        typeof a === "number" && Number.isFinite(a) && a > 0 &&
        typeof b === "number" && Number.isFinite(b) &&
        Math.abs(a - b) <= 0.002; // both 3 dp rounded
      if (
        oe.loop_count === 1 &&
        sb.every((v, i) => Math.abs(v - loopBb[i]!) <= TOL) &&
        match(identity.perim, oe.perimeter_mm) &&
        match(identity.shrink, oe.shrink)
      ) {
        return false;
      }
    }
    if (
      other.operation === "profile" && mergedBb !== null &&
      sb[0] < mergedBb[0] - TOL && sb[1] < mergedBb[1] - TOL &&
      sb[2] > mergedBb[2] + TOL && sb[3] > mergedBb[3] + TOL
    ) {
      return false;
    }
    if (loopBb === null) return true;
    return (
      sb[0] <= loopBb[2] + TOL && loopBb[0] <= sb[2] + TOL &&
      sb[1] <= loopBb[3] + TOL && loopBb[1] <= sb[3] + TOL
    );
  });
}


/** Bay outer form (v426bayhostcompose): a rectangle W x H
 * with a semicircular bay of radius r bulging from one side,
 * proven from stored scalars alone — five 90-degree corner
 * angles, perim = 2(bw+bh) + (pi-4)r solving r from the
 * bbox, area = W*H + pi*r^2/2 confirming which bbox axis
 * carries the bay (W the bay side's length, H the rect
 * depth), no notches, shrink in the bay band when present
 * (classifier reads ~7.2-7.4 at any r; a rect's 8 refuses).
 * The centre offset is not carried: ring lengths are
 * offset-independent except the d >= r gap chord, priced
 * centred (bounded residual), and the ring-forming bound
 * is loop_rings collapse_mm (the shorter mouth land,
 * measured by the classifier) capped at the centred land.
 * Anything unproven returns null and the caller keeps the
 * MRR/shrink-sum price byte-identical. Island clipping
 * against a bay needs the centre/side record
 * (bayclipmirror's bay_outer_mm, not in this base), so
 * bay+child and multi-island bay stay refused. */
interface BayForm {
  W: number;
  H: number;
  r: number;
  collapse: number | null;
  /** Canonical bay centre (bay on north edge, u along it)
   * from bay_outer_mm [side, centreOffset, radius]
   * (v426baycentreoffset stack wiring); null when the
   * record is absent/hostile — centred form stands. */
  c: number | null;
}
function bayOuterForm(e: PlanInputLayer["est"], grossArea?: number): BayForm | null {
  const angles = e.corner_angles_deg ?? null;
  if (angles === null || angles.length !== 5) return null;
  if (!angles.every((a) => Number.isFinite(a) && Math.abs(a - 90) <= 0.5)) return null;
  const bbox = e.bbox_mm ?? null;
  if (!plausibleBbox(bbox)) return null;
  const perim = e.perimeter_mm ?? 0;
  // grossArea: estFinish's bay+island form — e.area_mm2 is
  // net of the islands, the proof needs the outline area.
  const area = grossArea ?? e.area_mm2 ?? 0;
  if (!(perim > 0) || !Number.isFinite(perim) || !(area > 0) || !Number.isFinite(area)) {
    return null;
  }
  if ((e.notches?.length ?? 0) > 0) return null;
  const shrink = e.shrink ?? null;
  if (shrink !== null && !(shrink > 6.5 && shrink < 8.0)) return null;
  const bw = bbox[2] - bbox[0];
  const bh = bbox[3] - bbox[1];
  const r = (2 * (bw + bh) - perim) / (4 - Math.PI);
  if (!(r > 0.05) || !Number.isFinite(r)) return null;
  const tol = Math.max(0.1, 0.002 * area);
  const fits: { W: number; H: number }[] = [];
  for (const [W, H] of [
    [bw, bh - r],
    [bh, bw - r],
  ] as [number, number][]) {
    if (W > 2 * r + 0.02 && H > 0.02 && Math.abs(W * H + (Math.PI * r * r) / 2 - area) <= tol) {
      fits.push({ W, H });
    }
  }
  if (fits.length === 0) return null;
  if (fits.length === 2 && Math.abs(fits[0]!.W - fits[1]!.W) > 0.02) return null;
  const { W, H } = fits[0]!;
  let collapse: number | null = null;
  const rings = e.loop_rings;
  if (Array.isArray(rings) && rings.length === 1) {
    const c = rings[0]?.collapse_mm;
    if (typeof c === "number" && Number.isFinite(c) && c > 0) collapse = c;
  }
  // Centre record (bayclipmirror): canonical c as in
  // estPocketIsland's bay proof. Present-but-invalid
  // records carry no centre (scalar centred form stands,
  // never invented).
  let c: number | null = null;
  const rec = e.bay_outer_mm;
  if (
    Array.isArray(rec) && rec.length === 3 &&
    rec.every((v) => Number.isFinite(v)) &&
    Number.isInteger(rec[0]) && rec[0]! >= 0 && rec[0]! <= 3 &&
    Math.abs(rec[2]! - r) <= 0.01
  ) {
    const side = rec[0]!;
    const horiz = side === 0 || side === 2;
    const recW = horiz ? bw : bh;
    const recH = (horiz ? bh : bw) - rec[2]!;
    if (Math.abs(recW - W) <= 0.01 && Math.abs(recH - H) <= 0.01) {
      const cand = side === 0 || side === 3 ? rec[1]! : W - rec[1]!;
      if (cand - r > 0.01 && W - cand - r > 0.01) c = cand;
    }
  }
  return { W, H, r, collapse, c };
}

/** True offset-ring length of a bay outline at inset d
 * (generator pocketRings primitives, measured): the reflex
 * mouth corners make it non-monotone, so perim - shrink*d
 * decays far below the flown rings. Regimes: d <= r/2 the
 * merged bay arc; r/2 < d < r two 270-degree mouth join
 * arcs + the bay arc; d >= r one join arc of sweep
 * 2pi - atan(2r/d) + the gap chord to the west mouth line
 * (centred form). Caller proves d inside the ring-forming
 * bound (collapse / centred land / min(W,H)/2). */
function bayRingLen(bay: BayForm, d: number): number {
  const { W, H, r } = bay;
  // Centre-known d >= r: exact diagonal form
  // (v426baycentreoffset); null (past its bound) falls
  // back to the centred form below.
  if (d >= r && bay.c !== null) {
    const exact = bayGapRingMm(W, H, r, bay.c, d);
    if (exact !== null) return exact;
  }
  if (d <= r / 2) {
    const lines = 2 * (W + H) - 8 * d - 2 * Math.sqrt(Math.max(0, r * r - 2 * r * d));
    const arc = (r - d) * (Math.PI + 2 * Math.asin(Math.min(1, d / Math.max(r - d, 1e-9))));
    return lines + arc;
  }
  if (d < r) {
    return 2 * (W + H) - 2 * r + Math.PI * r + (2 * Math.PI - 8) * d;
  }
  const lines = 2 * (W + H) - 2 * r - 8 * d;
  const arc = d * (2 * Math.PI - Math.atan((2 * r) / d));
  const hyp = Math.hypot(d, 2 * r);
  const ex = W / 2 + r - (2 * r * d) / hyp;
  const ey = H - (d * d) / hyp;
  const chord = Math.hypot(ex - (W / 2 - r), ey - (H - d));
  return lines + arc + chord;
}

/** Step-edge rescue of a vanishing loop, sibling evidence
 * (v426pocketvanishloops, pocketvanishsibling §4.2): the
 * F13 step overcut flies an offset ring on a whole-arc
 * vanishing loop surrounded by a deeper annulus (circle r3
 * at EM6.35 flies the offset-0 ring, length = perim), per
 * loop in a multi-loop layer. Qualifying mirrors the
 * generator's deeperFor: same part, a profile, or a pocket
 * with a strictly lower floor_z (both floors known).
 * Rescue is priced only on positive evidence: siblings
 * undefined (not threaded — hand/stored calls) never
 * guards, byte-identical to before; production call sites
 * thread the layer set. A qualifying sibling with no valid
 * bbox guards; otherwise its bbox must touch/overlap/
 * contain the loop bbox (no loop bbox guards). Exemptions:
 * the loop's own deeper layer (bbox equal + loop_count 1 +
 * perim/shrink identity) and an outline profile strictly
 * containing the merged bbox. Hostile sibling entries
 * (non-array, null, est-less) prove nothing. Same name /
 * semantics as pocketvanishsibling's READY helper (single-
 * loop form, not in this tree) — stack owner dedups. */
function vanishStepRescuePossible(
  layer: PlanInputLayer,
  siblings: PlanInputLayer[] | undefined,
  loopBb: [number, number, number, number] | null,
  identity: { perim?: number; shrink?: number } | undefined,
  mergedBb: [number, number, number, number] | null,
): boolean {
  if (!Array.isArray(siblings)) return false;
  const TOL = 0.01;
  return siblings.some((other) => {
    if (other === null || typeof other !== "object" || other.est === null || typeof other.est !== "object") return false;
    if (other.layer === layer.layer) return false;
    if ((other.part ?? null) !== (layer.part ?? null)) return false;
    const qualifying =
      other.operation === "profile" ||
      (other.operation === "pocket" &&
        other.floor_z != null && layer.floor_z != null &&
        Number.isFinite(other.floor_z) && Number.isFinite(layer.floor_z) &&
        other.floor_z < layer.floor_z);
    if (!qualifying) return false;
    const sb = other.est.bbox_mm;
    if (!plausibleRecordBox(sb)) return true;
    if (loopBb !== null && identity !== undefined && other.operation === "pocket") {
      const oe = other.est;
      const match = (a: number | undefined, b: number | undefined): boolean =>
        typeof a === "number" && Number.isFinite(a) && a > 0 &&
        typeof b === "number" && Number.isFinite(b) &&
        Math.abs(a - b) <= 0.002;
      if (
        oe.loop_count === 1 &&
        sb.every((v, i) => Math.abs(v - loopBb[i]!) <= TOL) &&
        match(identity.perim, oe.perimeter_mm) &&
        match(identity.shrink, oe.shrink)
      ) {
        return false;
      }
    }
    if (
      other.operation === "profile" && mergedBb !== null &&
      sb[0] < mergedBb[0] - TOL && sb[1] < mergedBb[1] - TOL &&
      sb[2] > mergedBb[2] + TOL && sb[3] > mergedBb[3] + TOL
    ) {
      return false;
    }
    if (loopBb === null) return true;
    return (
      sb[0] <= loopBb[2] + TOL && loopBb[0] <= sb[2] + TOL &&
      sb[1] <= loopBb[3] + TOL && loopBb[1] <= sb[3] + TOL
    );
  });
}

/** Per-loop bbox proven-empty proof (v426multiloopbboxgap,
 * negocphantom §4.2): a merged multi-loop layer's union bbox
 * cannot prove emptiness (2x80x12 union half 18 > genWallOff
 * 13.175 at oc-10) although every loop's own bbox half-width
 * (6) can — an outline's inradius is at most its bbox min
 * dim / 2, so genWallOff past every half + 0.03 (the flown
 * sliver band: excess 0.02 flies, 0.03 empty) means no loop
 * forms a ring. This is the general proof where the collapse
 * records are capped (9999), inflated, or absent; fresh
 * per-loop bbox emission is v426multiloopexact/ringbboxemit,
 * the collapse-records guard v426negocphantom. Records are
 * trusted only when internally consistent with the merged
 * descriptors: one per contour, plausible bboxes contained
 * in the merged bbox whose union reproduces it, perim_mm
 * summing to the merged perimeter with each spanning its
 * bbox (perim >= 2*max side), and min_width not refuting
 * the smallest claimed min dim (classifier min_width is the
 * min-fold of loop bbox min dims, folded only downward).
 * Ledge-notched (filled) and island forms stand down
 * byte-identical, as does any absent/hostile record. */
function pocketPerLoopBboxEmpty(
  layer: PlanInputLayer,
  contours: number,
  perim: number,
  minWidth: number,
  genWallOff: number,
  toolR: number,
): boolean {
  const e = layer.est;
  const rings = e.loop_rings;
  if (contours <= 1 || !Array.isArray(rings) || rings.length !== contours) return false;
  if ((e.island_count ?? 0) >= 1 || !(minWidth > 0)) return false;
  const merged = e.bbox_mm;
  if (!plausibleBbox(merged)) return false;
  const ledgeLike = (ns: unknown): boolean =>
    Array.isArray(ns) &&
    ns.some(
      (n) =>
        n !== null && typeof n === "object" &&
        Number.isFinite((n as PocketNotch).width_mm) &&
        Number.isFinite((n as PocketNotch).mouth_mm) &&
        (n as PocketNotch).width_mm < 2 * toolR &&
        (n as PocketNotch).mouth_mm <= 2 * toolR,
    );
  if (ledgeLike(e.notches)) return false;
  let perimSum = 0;
  let minDimMin = Infinity;
  const union: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) {
    if (r === null || typeof r !== "object") return false;
    const b = r.bbox_mm;
    if (!plausibleBbox(b)) return false;
    if (b[0] < merged[0] - 0.01 || b[1] < merged[1] - 0.01 ||
        b[2] > merged[2] + 0.01 || b[3] > merged[3] + 0.01) return false;
    if (typeof r.perim_mm !== "number" || !Number.isFinite(r.perim_mm) || r.perim_mm < 0) return false;
    const w = b[2] - b[0];
    const h = b[3] - b[1];
    if (r.perim_mm < 2 * Math.max(w, h) - 0.01) return false;
    if (!Array.isArray(r.notches) || ledgeLike(r.notches)) return false;
    if (!(Math.min(w, h) / 2 + 0.03 < genWallOff)) return false;
    perimSum += r.perim_mm;
    minDimMin = Math.min(minDimMin, Math.min(w, h));
    union[0] = Math.min(union[0], b[0]);
    union[1] = Math.min(union[1], b[1]);
    union[2] = Math.max(union[2], b[2]);
    union[3] = Math.max(union[3], b[3]);
  }
  if (Math.abs(perimSum - perim) > 0.001 * contours + 0.001) return false;
  if (union.some((v: number, i: number) => Math.abs(v - merged[i]!) > 0.01)) return false;
  return minWidth <= minDimMin + 0.03;
}

export function estPocket(
  layer: PlanInputLayer,
  tool: PlanTool,
  st: ToolplanSettings,
  area: number | null = null,
  allowance = 0.0,
  // Deliberate wall overcut, mm/side (B24, V4.24 slice 8):
  // the island model's ring radii depend on the generator's
  // wallOff (toolR + allowance - overcut), and without it the
  // model would miss by ~1.15 s on the annulus (8 ring
  // traversals x 0.66 mm). The SLOT branch is overcut-aware
  // since v426slotovercut (its ring count/lengths/ramp read
  // genWallOff, like the ELSE branch since V4.24 D33.00 and
  // the FILLED branch since v426filledovercut). Defaults to
  // 0.0 (today's behaviour everywhere).
  overcutMm = 0.0,
  // Sibling layers for the vanishing-loop step-edge rescue
  // (v426pocketvanishsibling): threaded by production call
  // sites; undefined = not threaded, vanish guards price as
  // today (see vanishStepRescuePossible).
  // Sibling layers for the island-child vanish guard
  // (v426islandchildvanish): production sites thread the
  // layer set; undefined (hand/stored calls) prices as
  // today. Facing never guards (buildFacing has no deeper
  // regions) and its call site does not thread.
  siblings?: PlanInputLayer[],
): number {
  // Facing (V4.24 E1): a facing layer is a raster + contour pass,
  // not concentric rings — price it by its own estimator (see
  // estFacing). The dispatch is by operation, from every call
  // site: the pocket's filled/island/ring models do not apply.
  // The raster model needs the outline bbox; without one the
  // layer falls through to the pocket model (the pre-E1
  // behaviour) — a bbox-less facing priced contour-only would
  // drop its raster entirely (32.1 s -> 4.9 s on the B24
  // fixture). The classifier always emits bbox_mm on real
  // facing layers.
  if (layer.operation === "facing" && plausibleBbox(layer.est.bbox_mm)) {
    return estFacing(layer, tool, st);
  }
  layer = guardedDescriptorLayer(layer);
  const e = layer.est;
  // Zero-depth facing without a bbox (V4.26
  // facingphantomzero): the pocket-model fallback below would
  // phantom-price the same nothing — estFacing's guard, at the
  // dispatch, so every facing path prices depth <= 0 (or a
  // bogus depth) as the zero moves the generator flies.
  if (layer.operation === "facing") {
    const facingDepth = layer.est.depth_mm ?? layer.cut_depth;
    if (!(facingDepth > 0) || !Number.isFinite(facingDepth)) return 0;
  }
  // Hostile tool/allowance/overcut guard
  // (v426ringcounthostiletool, ringcollapsecnt §4.4): the
  // filled/slot/else/island branches read dia/stepover/
  // allowance/overcut raw, so NaN priced NaN, -Inf/tiny dia
  // threw or looped on an unbounded ring count, and a huge
  // overcut allocated a traversedRingGaps array linear in
  // the overcut (1e9 -> 393M entries). Guard form follows
  // the generator, never an invented price: dia non-finite/
  // <= 0 is refused loud by profileForPlanTool, so it prices
  // 0; stepover and allowance read buildPocket's own forms
  // (stepover > 0 ? it : dia*0.4; allowance > 0 ? it : 0);
  // overcut non-finite flies 0 rings (wallOff NaN/+/-Inf),
  // so it prices 0. Finite magnitudes clamp at the
  // descriptor sheet cap 10000, and ring counts cap at the
  // generator's pocketRings bound (202 rings, the island
  // branch's existing k<=200 form) at the three count sites
  // below — composing with the count form itself (the
  // ringcollapsecnt ceil-eps substitution lands inside the
  // same max(1, ...) the cap wraps). The guarded tool/
  // allowance/overcut flow into estPocketFilled/Island, so
  // every branch prices the same sanitized params. Legit
  // planner params (dia/stepover > 0, allowance >= 0,
  // overcut within its limit, counts under the cap) price
  // byte-identical.
  if (!(tool.dia_mm > 0) || !Number.isFinite(tool.dia_mm)) return 0;
  if (!Number.isFinite(overcutMm)) return 0;
  tool = {
    ...tool,
    dia_mm: Math.min(tool.dia_mm, 10000),
    stepover_mm: Math.min(tool.stepover_mm > 0 ? tool.stepover_mm : tool.dia_mm * 0.4, 10000),
  };
  allowance = allowance > 0 ? Math.min(allowance, 10000) : 0;
  overcutMm = Math.max(-10000, Math.min(overcutMm, 10000));
  if (area === null) area = e.area_mm2 ?? 0;
  const fullArea = e.area_mm2 ?? 0;
  // The allowance-adjusted area parameter is computed by
  // call sites from raw est fields: a hostile value prices
  // the guarded full area (v426swingdmaxnan).
  if (
    area === null ||
    !plausibleDescriptorArea(area, e.area_mm2 === undefined ? undefined : fullArea * (1 + 1e-6) + 0.01)
  ) {
    area = fullArea;
  }
  const perim = e.perimeter_mm ?? 0;
  const minWidth = minWidthMm(e);
  const depth = depthMm(layer);
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const stepdown = Math.max(estStepdownMm(tool), 0.1);
  const stepover = Math.max(tool.stepover_mm, 0.1);
  const toolR = tool.dia_mm / 2.0;
  // Ring pitch for the slot/else ring models below (the
  // generator's floorR cap); the MRR term keeps stepover.
  const pitch = estPocketPitchMm(tool, stepover);
  const gap = clearanceGapMm(layer, st);
  // Classifier shrink (V4.23, V3 finding-6 (C1)/(l) port): the
  // slot branch's ring lengths use the classifier's shrink (the
  // true per-vertex contraction), not the Steiner 2*pi — ring k
  // is perim - shrink*(toolR + k*pitch). The ring0 tail
  // below already used it; the slot branch did not.
  const shrink0 = e.shrink ?? null;
  const contours = loopCount(layer);
  // The generator's wall offset (buildPocket), needed here
  // for the trimmed-spike fallback and below for the no-ring
  // guard: toolR + allowance - overcutMm - 0.01 (the 0.01
  // centreline nudge, overcutMm pockets only).
  const genWallOff = toolR + allowance - overcutMm - (overcutMm > 0 ? 0.01 : 0);
  // Ring proof at genWallOff (v426shrinklarge): a loop_rings
  // collapse above it (fresh classifier always emits the
  // records; collapse > d means the offset forms a ring), a
  // single-loop inradius above it (measured inradius
  // underestimates by at most 0.071, so above is safe), or a
  // min_width above the tool diameter 2*(toolR + allowance)
  // (stored ests without ring records — a passage the tool
  // fits without overcut credit; min_width > 2*genWallOff
  // alone is NOT proof: D49.00's 1.5 mm triangle passes it
  // via its 0.044 overcut yet forms no ring, inradius 0.44).
  // An island pocket's min_width is its channel width, so
  // there min_width > 2*genWallOff does prove the channel
  // ring (annulus 5.03 > 2*2.505 with overcut). The
  // tight-square / D49 / trap / thin-triangle zero pins all
  // fail every arm.
  const ringProven =
    (Array.isArray(e.loop_rings) &&
      e.loop_rings.some((r) => plausibleCollapse(r?.collapse_mm) && (r.collapse_mm > genWallOff || bandFormsAt(r.collapse_bands_mm, genWallOff)))) ||
    (contours === 1 && e.inradius_mm !== undefined && e.inradius_mm > genWallOff) ||
    minWidth > 2 * (toolR + allowance) ||
    (islandCountOf(e) >= 1 && minWidth > 2 * genWallOff);
  // A present-but-degenerate shrink (hairpin ~7e15) prices
  // as Steiner per loop (shrinkFactor); an absent shrink
  // keeps the historical 2*pi total (stored ests predating
  // the field price as before, merged or not). A
  // plausible-but-large shrink whose linear ring-0 length is
  // non-positive with a proven ring (acute spike trimmed off
  // a broad pocket) prices Steiner per loop instead of
  // zeroing/clamping (trimmedShrinkFactor); the absent case
  // keeps its 2*pi total unless the same crossing is proven,
  // where per-loop Steiner is the fallback.
  const sFactor =
    shrink0 === null
      ? ringProven && perim - 2 * Math.PI * genWallOff <= 1e-9
        ? 2 * Math.PI * contours
        : 2 * Math.PI
      : trimmedShrinkFactor(shrink0, perim, genWallOff, ringProven, contours);
  const nPasses = passes(depth, stepdown);
  // Filled pocket (V3.14 leftovers, item 1): the outline
  // carries narrow notches that the generator fills as ledges
  // per tool (width and mouth < 2*toolR). Single-pocket layers
  // only — a merged layer's bbox/shrink span several pockets,
  // and the filled branch's single-outline model does not apply.
  const notches = Array.isArray(e.notches) ? e.notches : [];
  const ledgeSet = notches.filter((n) => isLedgeNotch(n, toolR, perim));
  // Inconsistent ledge set prices the unfilled path
  // (plausibleLedgeSet, v426recordcountexplosion); the
  // filled outline's perimeter also stays positive.
  const ledges =
    plausibleLedgeSet(ledgeSet, perim) &&
    ledgeSet.reduce((s, n) => s + (n.orig_mm - n.mouth_mm), 0) < perim
      ? ledgeSet
      : [];
  const bbox = e.bbox_mm ?? null;
  // The filled/else branches read the guarded factor, not
  // the raw est value: a degenerate or trimmed-spike shrink
  // reaches estPocketFilled as Steiner, so its rings price
  // instead of clamping to 0. Absent stays absent (the
  // branches' presence guards are unchanged).
  const shrink = shrink0 === null ? null : sFactor;
  if (ledges.length > 0 && bbox !== null && shrink !== null && shrink !== undefined && contours === 1) {
    // Filled-loop trim knots ride the single loop's ring-fit
    // record (v426filledtrimknots); a merged/absent record
    // keeps the linear filled model.
    const trimRecords =
      e.loop_rings?.length === 1 ? e.loop_rings[0]!.filled_trim_events : undefined;
    return estPocketFilled(
      layer, tool, st, ledges, bbox, shrink, allowance,
      overcutMm, trimRecords, shrinkFactor(shrink0),
    );
  }
  // Trim-event piecewise ring lengths (v426trimregime-
  // piecewise): complete loop_rings with measured knots
  // price every ring offset from P(d) itself — slot/else
  // ring march, no-ring guard, and the merged tail below.
  // Ledge-filled outlines keep the filled model (knots were
  // measured on the raw outline; the generator offsets the
  // filled one), and no-events layers keep sFactor exactly.
  const trimContourAt = (d: number): number | null =>
    ledges.length === 0 ? aggregateTrimContour(layer, contours, d) : null;
  const ringLenAt = (d: number): number =>
    trimContourAt(d) ?? perim - sFactor * d;
  // Vanishing-loop step-edge rescue, union of
  // v426pocketvanishsibling (single-loop island/child-free)
  // and v426pocketvanishloops (multi-loop / child-carrying;
  // single-loop island stays 0, island clip kills the ring):
  // each whole-arc vanishing loop surrounded by a deeper
  // annulus flies the F13 step ring (k=0 only), length at
  // most its perim — price the per-loop bound (ramp hypot +
  // plunge + rapids per level, plus the bottom flat) for
  // every loop with positive rescue evidence. Consistent
  // loop_rings price per loop; old/bogus records price the
  // merged perim split evenly across contours. No evidence
  // prices 0 exactly as before.
  const vanishRescuePrice = (): number => {
    if (
      layer.operation !== "pocket" ||
      !(depth > 0) || !Number.isFinite(depth) ||
      !plausibleRecordPerim(perim)
    ) {
      return 0;
    }
    const islandCarrying =
      (e.island_count ?? 0) > 0 || (e.islands?.length ?? 0) > 0;
    const childCarrying = (e.child_outers?.length ?? 0) > 0;
    if (contours === 1 && islandCarrying) return 0;
    if (contours === 1 && !childCarrying) {
      const loopBb = plausibleRecordBox(e.bbox_mm) ? e.bbox_mm : null;
      if (
        !vanishStepRescuePossible(
          layer, siblings, loopBb,
          { perim: e.perimeter_mm, shrink: e.shrink }, loopBb,
        )
      ) return 0;
      let total = perim / feed;
      for (let li = 0; li < nPasses; li++) {
        const levelDepth = Math.min((li + 1) * stepdown, depth);
        const drop = levelDepth - Math.min(li * stepdown, depth);
        total += Math.hypot(perim, drop) / feed;
        total += (gap + li * stepdown) / plunge;
        total += (gap + levelDepth + APPROACH_MM) / RAPID_MM_S;
      }
      return total;
    }
    const mergedBb = plausibleRecordBox(e.bbox_mm) ? e.bbox_mm : null;
    const rings = e.loop_rings;
    const tol = 0.0015 * contours + 0.001;
    const consistent =
      contours > 1 &&
      Array.isArray(rings) && rings.length === contours &&
      rings.every(
        (r) =>
          r !== null && typeof r === "object" &&
          plausibleRecordPerim(r.perim_mm) &&
          typeof r.shrink === "number" && Number.isFinite(r.shrink) && r.shrink >= 0,
      ) &&
      Math.abs(rings.reduce((sum, r) => sum + r.perim_mm, 0) - perim) <= tol &&
      (e.shrink === undefined ||
        (Number.isFinite(e.shrink) &&
          Math.abs(rings.reduce((sum, r) => sum + r.shrink, 0) - e.shrink) <= tol));
    let bounds: number[] = [];
    if (consistent) {
      for (const r of rings!) {
        const loopBb = plausibleRecordBox(r.bbox_mm) ? r.bbox_mm : null;
        if (
          vanishStepRescuePossible(
            layer, siblings, loopBb,
            { perim: r.perim_mm, shrink: r.shrink }, mergedBb,
          )
        ) {
          bounds.push(r.perim_mm);
        }
      }
    } else if (
      vanishStepRescuePossible(
        layer, siblings, mergedBb,
        { perim: e.perimeter_mm, shrink: e.shrink }, mergedBb,
      )
    ) {
      bounds = Array.from({ length: contours }, () => perim / contours);
    }
    let total = 0;
    for (const bound of bounds) {
      total += bound / feed;
      for (let li = 0; li < nPasses; li++) {
        const levelDepth = Math.min((li + 1) * stepdown, depth);
        const drop = levelDepth - Math.min(li * stepdown, depth);
        total += Math.hypot(bound, drop) / feed;
        total += (gap + li * stepdown) / plunge;
        total += (gap + levelDepth + APPROACH_MM) / RAPID_MM_S;
      }
    }
    return total;
  };
  // No-ring guard (V4.24 slice 9, finding-6 (3)): the
  // generator emits no ring when the k=0 offset vanishes —
  // wallOff = toolR + allowance - overcutMm - 0.01 (the 0.01
  // centreline nudge, overcutMm pockets only; buildPocket) —
  // and a level with no moves prices no cut AND no
  // plunge/rapid. The test is the ring-0 length,
  // perim - shrink * genWallOff <= 0: a surviving offset
  // has positive true length, and the linear length equals
  // it while the offset is simple — but past the first trim
  // (acute spike on a broad pocket) the linear length goes
  // negative while the trimmed ring survives, so the guard
  // stands down when a ring is proven (ringProven above,
  // v426shrinklarge; sFactor already prices Steiner there).
  // The overcutMm MUST enter
  // it: the estimator's wall offset (toolR + allowance) is
  // larger than the generator's, so a guard without the
  // overcutMm would zero pockets that fit only via it.
  // Unfilled path only: the generator fills notches before
  // offsetting, so a filled loop can survive where the raw
  // loop does not. The epsilon absorbs float noise at the
  // exact-collapse boundary (the generator's own 0.01 nudge
  // already moves a point-collapse off the boundary, so a
  // length at/below it is genuinely empty). The test sums
  // over the layer's loops (perim and shrink both add on
  // merge), so it fires only when the layer's total ring-0
  // length is non-positive — a layer mixing a cuttable
  // pocket with many uncuttable ones could in principle
  // mis-fire; no such layer exists in the five jobs (the
  // milestone-1 scan found only single-loop D49.00).
  // Known limitation: the test under-detects skinny shapes
  // (a long narrow slot's Steiner length stays positive
  // while its offset is empty) — the exact test needs the
  // classifier to emit inradius_mm (V3 has it; V4 does not).
  if (!ringProven && ringLenAt(genWallOff) <= 1e-9) {
    return vanishRescuePrice();
  }
  // Inradius guard (V4.24 inradius slice, finding-6 (3)): the
  // perim test is the Steiner length, which stays positive while
  // the offset is empty on any non-triangular outline — the exact
  // test is the classifier's inradius_mm: the offset at
  // genWallOff is empty iff inradius <= genWallOff. The +0.071
  // is the grid's half-diagonal bound (0.1/sqrt(2)): the measured
  // value can underestimate the true inradius by at most that, so
  // firing only when measured + 0.071 <= genWallOff never fires
  // on a pocket the generator cuts (the price is missing shapes
  // whose true inradius sits within 0.071 below the wall offset).
  // Single-loop layers only: the min-folded inradius governs the
  // TIGHTEST loop, but a multi-loop layer cuts iff ANY loop forms
  // a ring (kookabus D0.60: 11 loops, loops 5/6 at 0.328 mm neck,
  // inradius ~0.164, while the layer cuts ~1251 s) — the
  // per-loop case is the filed ring-fit remainder, not this slice.
  const inr = e.inradius_mm;
  if (inr !== undefined && contours === 1 && inr + 0.071 <= genWallOff) {
    return vanishRescuePrice();
  }
  // Per-loop bbox proven-empty guard (v426multiloopbboxgap):
  // every loop's own bbox half-width + 0.03 below genWallOff
  // proves no loop forms a ring, where the merged bbox and
  // capped/absent collapse records cannot. See
  // pocketPerLoopBboxEmpty for the consistency gates.
  if (pocketPerLoopBboxEmpty(layer, contours, perim, minWidth, genWallOff, toolR)) {
    return 0;
  }
  // Island branch (V4.24 slice 8): an island pocket is priced
  // by its entries, never by the slot/MRR area sweep — the
  // MRR charges the uncut island disc and prices every ring
  // once. Guards fail safe to the slot/MRR path below.
  const island = estPocketIsland(layer, tool, st, overcutMm, allowance, siblings);
  if (island !== null && !island.concaveClipBound) return island.t;
  // Proven-concave rect clip (v426ringclipconcaveveto): fall
  // through to the fallback below and price the max of the
  // two lower bounds at the end.
  const islandClipBound = island?.t ?? null;
  // The MRR prices WHOLE levels (V4.24 slice 5, V3 gap-check
  // fix): passes x area / (feed x pitch), pitch the generator's
  // ring pitch (estPocketPitchMm, v426bullmrrpitch) — the rings
  // tile the area at pitch, so area/stepover under-priced a
  // bull-nose / wide-stepover tool and capped the ring sum
  // below the flown traversal. area/pitch charges the wall
  // band the rings do not tile, so where the MRR binds it is a
  // bound on the traversal, not the traversal itself (pure-MRR
  // disc R40 bull R2: 151.170 est vs 134.330 flown, old form
  // 74.538). The old formula
  // divided by the full stepdown and priced FRACTIONAL levels —
  // a pocket 1.5 mm deep with a 3.0 mm stepdown was charged
  // 0.5 levels while the generator still runs one full level
  // (real-container P02 D1.50: 6.38 s vs the true 12.76 s).
  // No ring-0 ramp delta on top of the MRR (v426ramphoriz
  // decision): the MRR is an area sweep, not a traversal sum,
  // and the else branch likewise adds no delta when the
  // MRR wins their min — the ramp's 3D excess is priced only
  // where the cut term is the ring traversal itself.
  const mrrT = (nPasses * area) / Math.max(feed * estPocketPitchMm(tool, stepover), 0.01);
  const slotR = perim > 0 && minWidth > 0 ? fullArea / ((perim * minWidth) / 2.0) : 0.0;

  // Level-boundary horizontal span (V4.23, finding-6 (n) port):
  // the next level starts at ring 0's start and the previous
  // level ends at the last traversed ring's start; ring starts
  // are collinear on the first vertex's bisector ray, so the
  // level-1+ horizontal return is span_mm = sum(traversed ring
  // gaps) x pitch x ringFeedFactor. Level 0 keeps the
  // nominal 10 mm (its true horizontal is the approach from
  // the previous operation's end, which the layer estimator
  // cannot see — E3's domain). MRR-fallback layers have no
  // derivable ring structure (span null) and keep the nominal.
  // Single-contour only: a multi-loop pocket's approaches are
  // INTER-loop distances the estimator cannot see, so the
  // nominal stands there. The span is a rapid, so MRR never
  // double-counts it — the cut term prices no rapids.
  // The inter-ring feed term (finding-6 (m)) is priced from
  // the same gaps/factor — the generator feeds between ring
  // starts at feed, not at rapid — but ONLY when the cut term
  // is the ring sum: on top of a winning MRR it would
  // double-count the jogs (the MRR's area sweep already
  // prices the traversal between rings). V4.23 withheld the
  // feed term from the else branch on that ground, citing
  // "MRR 35.43 vs motion cut+feed 35.86" for container D6.00
  // — that comparison mixed the plunge feeds into the motion
  // cut (motion cut net of plunges is 34.56 s, and the ring
  // sum + tail + feed is 33.72 s). V4.24 slice 5 re-derived
  // the else-branch cut as the ring sum (see below), so the
  // feed term lands here with it: the cut becomes a ring
  // traversal again, and the feed between its rings is real.
  let spanMm: number | null = null;
  let feedT = 0.0;
  let cutT: number;
  // Bay ring model (v426bayhostcompose): a proven bay outer
  // with no island and no child outers prices its true
  // offset rings (bayRingLen) out to the collapse bound,
  // uncapped by the MRR — the area sweep is not a bound
  // here, the reflex mouth join arcs keep ring lengths
  // ~flat while the shrink-form sum decays (80x80 r5:
  // MRR/shrink-sum 96.648 vs flown 131.157; cx25 lands
  // 20/50 the bbox ring count over-priced +21%). Without a
  // collapse record (old stored est) the land bound is
  // unproven and the MRR/shrink-sum stands byte-identical.
  // Bay+island/child/multi-island never reach here as a
  // bay price: island_count/child guards refuse, and the
  // island branch above already refused the bay angles.
  let bayTailLen: number | null = null;
  const bay =
    contours === 1 && (e.island_count ?? 0) === 0 && (e.child_outers?.length ?? 0) === 0
      ? bayOuterForm(e)
      : null;
  const bayBound =
    bay !== null && bay.c !== null
      ? Math.min(bay.c - bay.r, bay.W - bay.c + bay.r) + 0.1
      : bay !== null && bay.collapse !== null
        ? Math.min(bay.collapse, bay.W / 2 - bay.r + 0.1)
        : null;
  if (bay !== null && bayBound !== null && genWallOff > 0 && genWallOff < bayBound) {
    const ringLens: number[] = [];
    for (let k = 0; ; k++) {
      const d = genWallOff + k * pitch;
      if (!(d < bayBound) || !(d < Math.min(bay.W, bay.H) / 2)) break;
      ringLens.push(bayRingLen(bay, d));
    }
    if (ringLens.length === 0) {
      cutT = mrrT;
    } else {
      bayTailLen = ringLens[0]!;
      let ring0Ramp = 0.0;
      for (let li = 0; li < nPasses; li++) {
        const drop = Math.min((li + 1) * stepdown, depth) - Math.min(li * stepdown, depth);
        ring0Ramp += Math.hypot(ringLens[0]!, drop);
      }
      const inner = ringLens.slice(1).reduce((s, x) => s + x, 0);
      cutT = (inner * nPasses + ring0Ramp) / feed;
      // Ring starts march the start corner's bisector: a
      // rect-corner start (bbox or land corner,
      // v426baymouthconnect scalar proof) connects over
      // sqrt(2)*pitch; mouth/other starts keep pitch.
      const fac = bayRectCornerStart(e) ? Math.SQRT2 : 1.0;
      const gapSum = traversedRingGaps(ringLens.length, pitch, toolR).reduce((a, b) => a + b, 0);
      spanMm = gapSum * pitch * fac;
      feedT = (gapSum * pitch * fac * nPasses) / feed;
    }
  } else if (slotR >= 0.7 && slotR <= 1.3 && perim > 0 && minWidth > 0) {
    // Ring count (V4.24 slot residuals): a ring at offset d survives
    // only while d < minWidth/2 — at d = minWidth/2 exactly the loop
    // has collapsed to a zero-width segment and offsetLoop returns
    // null, so pocketRings stops there and the generator never
    // traverses it. The old floor(x)+1 counted that degenerate ring
    // whenever (minWidth/2 - toolR)/stepover landed exactly on an
    // integer (kookabus D21.20 on EM1.00: (0.9-0.5)/0.4 = 1.0, so it
    // charged a second ring of 38.0 mm/level that does not exist —
    // +207.29 s of cut over-price). ceil(x) counts exactly the
    // k with offset + k*pitch < minWidth/2, and equals floor(x)+1
    // for every non-integer x, so only the exact hit changes. The
    // 1e-9 absorbs float noise at the exact-collapse boundary.
    // Offset is genWallOff, not toolR (v426slotovercut): overcut
    // slots gain rings, allowance slots lose them; 202 cap is
    // pocketRings' own, ceil-eps counts only d < minWidth/2.
    // Collapse cap (v426slotcollapsecap): a pinch-collapse
    // loop forms no ring past collapse_mm however wide
    // min_width reads — cap the count at the validated
    // loop_rings collapse (absent/hostile/ledge-filled
    // records keep today's count byte-identical).
    const slotCap = collapseRingCap(layer, contours, toolR, genWallOff, pitch);
    const rings = Math.min(
      202,
      Math.max(
        1,
        Math.min(
          Math.ceil((minWidth / 2.0 - genWallOff) / pitch - 1e-9),
          slotCap ?? Number.POSITIVE_INFINITY,
        ),
      ),
    );
    let ringLen = 0.0;
    let ring0Len = 0.0;
    for (let k = 0; k < rings; k++) {
      const dK = genWallOff + k * pitch;
      const linearK = perim - sFactor * dK;
      let lenK = Math.max(
        0.0,
        linearK > 0 && trimContourAt(dK) === null && shrink0 !== null && plausibleShrink(shrink0, contours) && sFactor === shrink0
          ? linearK + tipArcDelta(e.tip_arcs, dK, perim)
          : linearK,
      );
      // Merged filled loops march their trim deviation on
      // top of the aggregate bundle (v426filledmultiloop-
      // march); ring 0's deviation rides the per-loop ramp
      // lens below, rings k>=1 the merged length here.
      if (k > 0) {
        const deltas = filledMultiLoopDeltas(layer, contours, toolR, dK);
        if (deltas !== null) {
          lenK = Math.max(0.0, lenK + deltas.reduce((a, b) => a + b, 0));
        }
      }
      if (k === 0) ring0Len = lenK;
      else ringLen += lenK;
    }
    // Ring 0 is the per-level ramp (prevZ -> levelZ, drop = the
    // level step), rings k>=1 flat — price ring 0 at its 3D
    // length per level (v426ramphoriz; the else branch's form),
    // per loop where loop_rings was emitted (v426rampring0:
    // hypot(merged, drop) understated the per-loop hypot sum;
    // merged fallback without records). Each filled loop's
    // trim deviation at toolR rides its own lens
    // (v426filledmultiloopmarch; deltas non-null only with
    // complete records, where the lens split is per-loop).
    const ring0BaseLens = ring0LoopLens(layer, contours, genWallOff, ring0Len);
    const ring0Deltas = filledMultiLoopDeltas(layer, contours, toolR, genWallOff);
    const ring0Lens =
      ring0Deltas !== null && ring0Deltas.length === ring0BaseLens.length
        ? ring0BaseLens.map((len, i) => Math.max(0.0, len + ring0Deltas[i]!))
        : ring0BaseLens;
    let ring0Ramp = 0.0;
    for (let li = 0; li < nPasses; li++) {
      const drop = Math.min((li + 1) * stepdown, depth) - Math.min(li * stepdown, depth);
      for (const len of ring0Lens) ring0Ramp += Math.hypot(len, drop);
    }
    const ringT = (ringLen * nPasses + ring0Ramp) / feed;
    // No MRR cap on the slot ring sum (v426slotmrrcap,
    // slotovercut §4.1): the generator traverses every ring
    // once per level, so ringT IS the flown traversal; the
    // area sweep only bounds it while the descriptor area
    // tiles the rings (consistent rect census ringT/mrrT
    // 0.53-0.92, byte-identical there). Where the area stops
    // describing the traversal — slotR at the 0.7 gate with
    // low shrink, the allowance-adjusted area override, or
    // overcut-expanded rings (oc3 80x12 ringT 16.237 >
    // mrrT 12.598 once genWallOff lengths stack) — the cap
    // under-priced the cut and the feed term below was
    // dropped with it. The slotR gate bounds the exposure
    // (perim <= 2*area/(0.7*minWidth), rings <=
    // minWidth/(2*pitch)+1), so no perim>>area explosion
    // reaches this branch; the else branch keeps its cap
    // for exactly that record class. Feed term unconditional,
    // else-branch parity: the generator feeds between rings
    // whichever cut form prices.
    cutT = ringT;
    const gapSum = traversedRingGaps(rings, pitch, toolR).reduce((a, b) => a + b, 0);
    const fac = ringFeedFactor(layer);
    if (contours === 1) spanMm = gapSum * pitch * fac;
    feedT = (gapSum * pitch * fac * nPasses) / feed;
  } else {
    cutT = mrrT;
    // Else-branch ring structure (V4.23 span, V4.24 slice 5
    // cap + feed): no ring set exists for a non-slot pocket,
    // so the ring count is derived from the bounding box (V3
    // (A) shape) and the span is priced only under V3's
    // guards — single contour, no islands (an island pocket's
    // rings clip into runs re-entered from clearance), and the
    // bbox + shrink present. island_count is emitted only when
    // nonzero (V4.17 pattern), so absent means 0.
    // Ring-cap (V4.24 slice 5, V3 (j)/(k) re-derived): the
    // generator traverses every ring once per level (plus the
    // bottom-level ring-0 flat, which the tail below already
    // adds once), so the per-level traversal is the FULL ring
    // sum — cutT = min(mrrT, fullT), trust-bound-gated to
    // fullT where the descriptor proves the ring model
    // (v426elsemrrcap, at the cutT assignment below).
    // V3's kept-ring sum is
    // deliberately NOT ported: its premise is the finding-13
    // drop, which does not exist in V4's generator, and the
    // measurement refutes it on every layer (kookabus D33.00:
    // kept 132.04 s vs motion cut 210.13 s; full 193.83 s).
    // The feed term is added OUTSIDE the min — the generator
    // feeds between the rings whichever cut formula wins.
    const hasRingModel =
      contours === 1 &&
      islandCountOf(e) === 0 &&
      !(Array.isArray(e.islands) && e.islands.length > 0) &&
      bbox !== null &&
      shrink !== null &&
      shrink !== undefined;
    if (hasRingModel) {
      // Ring count and lengths use the GENERATOR's wall offset
      // (genWallOff — toolR + allowance - overcut - 0.01, see the
      // no-ring guard above), not toolR + allowance: with an
      // overcut the generator's rings sit further out and more of
      // them fit (V4.24 D33.00: a 6x5.6 rect with overcut 0.375
      // cuts the 0.42x0.02 sliver ring at wallOff 2.79, while the
      // overcut-blind length clamped to 0). The slot branch reads
      // genWallOff the same way since v426slotovercut.
      // Ring count ceil-eps (v426ringcollapsecnt, as slot):
      // floor(x)+1 counted the collapsed ring at exact
      // bbox-half (20x16.51 rect: 3 priced, 2 flown); ceil
      // counts genWallOff + k*pitch < min(bbox)/2 only, and
      // equals floor(x)+1 off the exact integer.
      // Collapse cap (v426slotcollapsecap), as the slot arm:
      // the bbox-half bound prices rings past a pinch
      // collapse (tri-notch parent: 7 priced, 2 flown).
      const elseCap = collapseRingCap(layer, contours, toolR, genWallOff, pitch);
      const nRings = Math.min(
        202,
        Math.max(
          1,
          Math.min(
            Math.ceil((Math.min(bbox[2] - bbox[0], bbox[3] - bbox[1]) / 2.0 - genWallOff) / pitch - 1e-9),
            elseCap ?? Number.POSITIVE_INFINITY,
          ),
        ),
      );
      const gapSum = traversedRingGaps(nRings, pitch, toolR).reduce((a, b) => a + b, 0);
      const fac = ringFeedFactor(layer);
      spanMm = gapSum * pitch * fac;
      let ringLen = 0.0;
      let ring0Len = 0.0;
      for (let k = 0; k < nRings; k++) {
        const dK = genWallOff + k * pitch;
        const linearK = perim - sFactor * dK;
        const lenK = Math.max(
          0.0,
          linearK > 0 && trimContourAt(dK) === null && shrink0 !== null && plausibleShrink(shrink0, contours) && sFactor === shrink0
            ? linearK + tipArcDelta(e.tip_arcs, dK, perim)
            : linearK,
        );
        if (k === 0) ring0Len = lenK;
        else ringLen += lenK;
      }
      // Ring 0 is traversed once per level as a RAMP (the
      // generator's contourMoves descends prevZ -> levelZ while
      // tracing it), so its per-level length is the 3D ramp
      // length, not the XY length (V4.24 D33.00: the sliver
      // ring's ramp is 3.126 mm/level vs 0.88 mm XY). Rings k>=1
      // are traversed flat at levelZ. The drop is the level
      // step — stepdown, less on a partial last level, the
      // depth itself on a shallow single level (v426ramphoriz;
      // the old hypot(len, stepdown) every level overstated
      // both). This ring sum is single-contour guarded above,
      // so ring0Len IS the one loop's length — the per-loop
      // split (v426rampring0, slot branch) cannot move it, and
      // a multi-loop else layer prices pure MRR (no ramp delta
      // on an area sweep, ramphoriz decision). The helper call
      // keeps both branches on the one ramp form.
      const ring0Lens = ring0LoopLens(layer, contours, genWallOff, ring0Len);
      let ring0Ramp = 0.0;
      for (let li = 0; li < nPasses; li++) {
        const drop = Math.min((li + 1) * stepdown, depth) - Math.min(li * stepdown, depth);
        for (const len of ring0Lens) ring0Ramp += Math.hypot(len, drop);
      }
      const fullT = (ringLen * nPasses + ring0Ramp) / feed;
      feedT = (gapSum * pitch * fac * nPasses) / feed;
      // Trust-bound-gated cap removal (v426elsemrrcap,
      // slotmrrcap §4.1): planner-range else forms never
      // bind the min (fullT/mrrT 0.21..0.96 — the MRR
      // charges the wall band the rings do not tile), but
      // overcut-expanded rings bind legitimately (rect40
      // oc2 fullT 21.217 vs mrrT 20.997, flown 21.216;
      // circR40 oc2 66.301 vs 65.965, flown 66.293 —
      // reachable via a raised max_overcut config or a
      // stored/hand plan). The cap's guard purpose is
      // descriptor falsification (perim>>area, shrink~0,
      // tiny area: fullT/mrrT 1.7..131, the linear ring
      // model counting perimeter the offsetting generator
      // fragments away). The priced ring sum obeys
      // sum_k max(0, P - s*(w+k*pitch)) <= P^2/(2*s*pitch)
      // + P, so P^2 <= 2.6*s*area bounds fullT/mrrT at
      // 1.3 + discrete/ramp terms; consistent descriptors
      // read P^2/(2*s*area) 1.0..1.19, falsified 5..131.
      // genWallOff >= 0 keeps the rings inside the outline
      // (oc > toolR centreline records stay capped). The
      // filled branch needs no gate: it never had the cap.
      const ringTrust =
        genWallOff >= 0 &&
        Number.isFinite(perim) &&
        Number.isFinite(area) &&
        area > 0 &&
        sFactor > 0 &&
        perim * perim <= 2.6 * sFactor * area;
      cutT = ringTrust ? fullT : Math.min(mrrT, fullT);
    } else if (pitch < stepover && (e.island_count ?? 0) === 0 && (contours === 1 || shrink0 !== null)) {
      // Pure-MRR wall band (v426bullmrrwallband, bullmrrpitch
      // §4.2): here mrrT IS the cut term (no ring model), and
      // area/pitch charges the wall band the rings do not tile
      // (bull disc R40 pure 151.170 vs flown 134.330, square
      // 192.240 vs 171.024; the bbox+shrink else twins price
      // 134.530 / 170.721). Where the pitch cap binds
      // (pitch < stepover — bull-nose / wide-stepover flat;
      // planner pitch == stepover, so production is
      // byte-identical) and perim proves the outline, price
      // the traversal by the midpoint Steiner tile: ring
      // lengths perim - sFactor*d at d = genWallOff + k*pitch
      // sum to A(genWallOff - pitch/2)/pitch with
      // A(d) = fullArea - perim*d + sFactor/2*d^2 the offset
      // area (midpoint rule, exact for linear ring length;
      // A(genWallOff)/pitch alone under-prices by half the
      // ring-0 length). Full area/perim, not the allowance
      // area override: genWallOff already carries the
      // allowance. Single-loop absent shrink prices Steiner
      // 2*pi (the tail's convention); multi-loop needs the
      // merged shrink (absent would undercount the quadratic
      // term). Island fail-safe records are excluded (perim
      // spans island contours the tile cannot separate). The
      // slot branch and the ring-model cap above keep mrrT as
      // their bound — the tile would cap slot/cap records
      // below their traversal. Tile area outside (0, fullArea]
      // (perim absent, comb perim >> area, hostile fields)
      // falls back to area/pitch byte-identical. Inter-ring
      // feed jogs + level span mirror the ring-model branch,
      // ring count from min_width (the slot formula), jog
      // length capped at 2*fullArea/perim so a hostile
      // min_width cannot invent travel; no min_width, no jogs.
      const tileD = genWallOff - pitch / 2.0;
      const tileArea = fullArea - perim * tileD + (sFactor / 2.0) * tileD * tileD;
      if (perim > 0 && Number.isFinite(perim) && tileArea > 0 && tileArea <= fullArea) {
        cutT = (nPasses * tileArea) / Math.max(feed * pitch, 0.01);
        if (contours === 1 && minWidth > 0) {
          const tileRings = Math.max(
            1,
            Math.ceil((minWidth / 2.0 - genWallOff) / pitch - 1e-9),
          );
          const jogMm =
            Math.min((tileRings - 1) * pitch, (2.0 * fullArea) / perim) *
            ringFeedFactor(layer);
          if (jogMm > 0) {
            spanMm = jogMm;
            feedT = (jogMm * nPasses) / feed;
          }
        }
      }
    }
  }
  // entry plunges: one plunge feed per level per ACTUAL
  // clearance entry (pocketEntryCount), not per contour — the
  // generator enters once per cutting loop per level, and the
  // loops it never enters (collapsed, unfilled) charge no
  // plunge, no retract, and no approach (V4.24 entry-count
  // fix: kookabus D0.60 est charged 33 feeds, motion has 27).
  const entries = pocketEntryCount(layer, toolR, genWallOff, contours);
  let plungeS = 0.0;
  for (let li = 0; li < nPasses; li++) {
    plungeS += (gap + li * stepdown) / plunge;
  }
  let total = cutT + entries * plungeS + feedT;
  // Island contour entries on the guard-fail fallthrough
  // (v426plungefallthroughentries, plungeentry §4.1): reaching
  // here with islands means estPocketIsland's guards failed
  // (non-circular outer, multi-island, missing start/winding,
  // incomplete child, multi-loop) or the filled branch did
  // not take the layer — but the generator still re-enters
  // every island contour from clearance per level
  // (buildPocket unfilled branch), and the entry term above
  // prices only the per-loop first-ring entries. Price the
  // proven contour entries: plunge to entryZ (gap +
  // entryDepth, the plungeentry/filled form — shallower than
  // prevZ on a partial last level), retract gap +
  // levelDepth, nominal APPROACH horizontal (this model's
  // per-entry convention; the true start-to-start distance
  // needs the unmodelled clipped-run sequence, whose entries
  // stay unpriced — a filed residual, not invented here).
  // Records must match island_count and pass the filled /
  // island branches' guard (plausibleIslandRecord +
  // islandEntryConsistent, v426bogusislandfields — the
  // inline complete-and-finite check this replaces priced
  // start-far / perim-inconsistent / degenerate / huge
  // records those branches refuse, v426fallthroughentries);
  // absent/mismatched/bogus records price nothing,
  // byte-identical to before. A contour that vanishes at
  // its flown offset (islandContourLen null at
  // toolR + allowance, the generator's island_too_small
  // skip) prices no entry, and an island bbox outside a
  // plausible outer bbox is refuted (a real island lies
  // inside its pocket; absent outer bbox refutes nothing).
  // Exact duplicate records are one island, priced once.
  const fallRecs = e.islands ?? null;
  const fallIslands =
    fallRecs === null
      ? null
      : fallRecs.filter(
          (isl, i) =>
            fallRecs.findIndex(
              (o) =>
                o.perim_mm === isl.perim_mm &&
                o.bbox_mm?.[0] === isl.bbox_mm?.[0] &&
                o.bbox_mm?.[1] === isl.bbox_mm?.[1] &&
                o.bbox_mm?.[2] === isl.bbox_mm?.[2] &&
                o.bbox_mm?.[3] === isl.bbox_mm?.[3] &&
                o.start_mm?.[0] === isl.start_mm?.[0] &&
                o.start_mm?.[1] === isl.start_mm?.[1] &&
                o.outward_mm?.[0] === isl.outward_mm?.[0] &&
                o.outward_mm?.[1] === isl.outward_mm?.[1],
            ) === i,
        );
  if (
    perim > 0 &&
    depth > 0 &&
    fallRecs !== null &&
    fallIslands !== null &&
    fallRecs.length > 0 &&
    fallRecs.length === (e.island_count ?? 0) &&
    fallIslands.every(
      (isl) =>
        plausibleIslandRecord(isl) &&
        islandEntryConsistent(isl) &&
        islandContourLen(isl, toolR + allowance) !== null &&
        (!plausibleBbox(bbox) ||
          (isl.bbox_mm[0] >= bbox[0] - 0.01 &&
            isl.bbox_mm[1] >= bbox[1] - 0.01 &&
            isl.bbox_mm[2] <= bbox[2] + 0.01 &&
            isl.bbox_mm[3] <= bbox[3] + 0.01)),
    )
  ) {
    let contourEntryS = 0.0;
    for (let li = 0; li < nPasses; li++) {
      const levelDepth = Math.min((li + 1) * stepdown, depth);
      const prevDepth = li === 0 ? 0.0 : Math.min(li * stepdown, depth);
      const entryDepth = Math.min(prevDepth, Math.max(0.0, levelDepth - stepdown));
      contourEntryS +=
        (gap + entryDepth) / plunge +
        (gap + levelDepth + APPROACH_MM) / RAPID_MM_S;
    }
    total += fallIslands.length * contourEntryS;
  }
  // rapids: per level per entry, one vertical retract (gap +
  // level_depth) and one horizontal approach — the nominal 10 mm
  // on level 0, the span on levels 1+ when it is derivable.
  // V4.16 pocket start_mm (Finding-6 port, F6 model): when the
  // classifier emitted the cutting loops' starts, the horizontal
  // approaches price the TRUE path the generator rapids —
  // `path` = Σ consecutive cutting-start distances (the
  // inter-loop jumps, once per level) and `ret` = last cutting
  // start → first cutting start (the level-boundary return —
  // buildPocket traverses the loops in the SAME order every
  // level, it does not snake, so the boundary jump is real).
  // Level 0 keeps the nominal first approach (APPROACH_MM):
  // the previous operation's end is invisible to the layer
  // estimator (E3's domain). Without the starts — or with a
  // single cutting loop, whose level-boundary return is a
  // within-loop span this model cannot see — the nominal stands.
  const cuttingStarts = (() => {
    const cutting = pocketCuttingRings(layer, toolR, genWallOff, contours);
    if (cutting === null) return null;
    const starts: [number, number][] = [];
    for (const r of cutting) {
      if (r.start_mm === undefined) return null;
      starts.push(r.start_mm);
    }
    return starts.length > 1 ? starts : null;
  })();
  let pathMm = 0;
  let retMm = 0;
  if (cuttingStarts !== null) {
    for (let i = 1; i < cuttingStarts.length; i++) {
      pathMm += Math.hypot(
        cuttingStarts[i]![0] - cuttingStarts[i - 1]![0],
        cuttingStarts[i]![1] - cuttingStarts[i - 1]![1],
      );
    }
    const first = cuttingStarts[0]!;
    const last = cuttingStarts[cuttingStarts.length - 1]!;
    retMm = Math.hypot(last[0] - first[0], last[1] - first[1]);
  }
  for (let li = 0; li < nPasses; li++) {
    const levelDepth = Math.min((li + 1) * stepdown, depth);
    total += (entries * (gap + levelDepth)) / RAPID_MM_S;
    if (cuttingStarts !== null) {
      total += (li === 0 ? APPROACH_MM + pathMm : retMm + pathMm) / RAPID_MM_S;
    } else if (li === 0 || spanMm === null) {
      total += (entries * APPROACH_MM) / RAPID_MM_S;
    } else {
      total += (entries * spanMm) / RAPID_MM_S;
    }
  }
  // Bottom-level outer-ring traversal (V3.14 leftovers, item 2,
  // corner shadow): the generator traverses rings[0] flat at the
  // floor on the bottom level for every ring count, so the floor
  // is flat to the wall. Add one ring-0 traversal at feed (the
  // filled branch already traverses every run flat per level, so
  // this is unfilled only). Ring 0 sits genWallOff inside the
  // outline (the generator's wall offset — V4.24 D33.00: with
  // overcut 0.375 the sliver ring is 0.88 mm, not the
  // overcut-blind 0); its length uses the classifier's shrink factor
  // (Steiner 2*pi when the classifier did not emit one). One
  // traversal per loop, on the bottom level only — and ring0Len
  // is ALREADY that sum: perim and shrink are the classifier's
  // MERGED sums over all loops, so ring0Len is the sum of every
  // loop's ring-0 length, and charging it once IS one traversal
  // per loop. (V4.24 slice 10: the old code multiplied by
  // contours, charging the merged sum once PER loop — kookabus
  // D0.60's 11 loops were charged 11 x 66.777 / 8 = 91.82 s for
  // a 4.55 s true bottom flat. The V3 tail this ports added
  // ring0_len / feed once per pocket for the same reason.)
  // The once-charged sum still over-prices the loops the
  // generator never flattens (skipped loops, and filled loops
  // whose runs flatten at every level) — V4.24 ringfit prices
  // that remainder per loop when the classifier emitted one
  // record per loop (multi-loop layers only; a single-loop
  // layer's filled/skipped cases are already priced by the
  // filled branch and the no-ring/inradius guards above).
  // A loop contributes its own ring-0 length, perim_i -
  // shrink_i * genWallOff, iff the generator flattens it: not
  // filled (any of its notches a ledge for this tool — the
  // estimator's existing test, applied per loop) and not
  // skipped (its collapse — the largest wall offset at which
  // it still forms a ring — above the plan's wall offset;
  // exact-degeneracy band: see pocketCuttingRings).
  // The fallback (no records, a length mismatch against
  // loop_count, or a single-loop layer) keeps the merged tail
  // as today.
  // The tail is a FLAT traversal, so it prices the XY ring length
  // (not the ramp length — the ramp term above is per-level only).
  const rings = pocketLoopRings(layer, contours);
  if (rings !== null) {
    let tailLen = 0;
    for (const r of rings) {
      const filled = ringFilled(r, toolR);
      const skipped = r.collapse_mm <= genWallOff && !bandFormsAt(r.collapse_bands_mm, genWallOff);
      if (filled || skipped) continue;
      // A spiked ring's flat prices Steiner, not the clamped
      // linear length: collapse > genWallOff (not skipped)
      // is the per-ring proof (v426shrinklarge).
      const tailFactor = trimmedShrinkFactor(r.shrink, r.perim_mm, genWallOff, true);
      const tailLinear = r.perim_mm - tailFactor * genWallOff;
      tailLen += Math.max(
        0,
        plausibleTrimEvents(r.trim_events, r.perim_mm)
          ? trimContourLen(r.perim_mm, r.shrink, genWallOff, r.trim_events)
          : tailLinear > 0 && plausibleShrink(r.shrink) && tailFactor === r.shrink
            ? tailLinear + tipArcDelta(r.tip_arcs, genWallOff, r.perim_mm)
            : tailLinear,
      );
    }
    total += tailLen / feed;
  } else {
    // A proven bay's bottom flat is its true ring-0 length,
    // not the shrink-form decay (v426bayhostcompose).
    const ring0Base = ringLenAt(genWallOff);
    const ring0Linear = perim - sFactor * genWallOff;
    const ring0Len = bayTailLen ?? Math.max(
      0.0,
      trimContourAt(genWallOff) === null && ring0Linear > 0 && shrink0 !== null && plausibleShrink(shrink0, contours) && sFactor === shrink0
        ? ring0Linear + tipArcDelta(e.tip_arcs, genWallOff, perim)
        : ring0Base,
    );
    total += ring0Len / feed;
  }
  return islandClipBound !== null ? Math.max(total, islandClipBound) : total;
}


/** Bottom-notch chain correction (v426shallowbottomtrim):
 * the flown offset form of one three-line-seg excursion
 * A->B->C->D in its mouth frame (A=(w/2,0), B=(x1,-h1),
 * C=(-x2,-h2), D=(-w/2,0), mouth neighbours on y=0),
 * minus the factor's chain share L + Fexc*d (L the chain
 * length, Fexc the mouth-arc sweeps plus the concave
 * bottom miter terms). While the raw offset chain stands
 * (mouth arcs per the generator's gouge guard — 5-degree
 * sampling against the non-incident chain segs and mouth
 * neighbour rays, refuse within d-0.05 — miter detour
 * where refused, inverted offset pieces flown as detour
 * stubs), the correction is the refused-miter excess.
 * Once the raw chain crosses itself (or a piece midpoint
 * gouges, or the mouth miters invert), the generator's
 * trimming offsetter flies the valid envelope: the two
 * mouth arcs and three offset segs split at every
 * crossing, kept where the midpoint sits at distance
 * >= d-0.02 from the chain and outside the material.
 * `trim` reports the trimming regime; `envelope` is the
 * envelope-form correction regardless (a sibling trim
 * trigger switches the whole loop to that path). Null
 * for a degenerate/hostile record (non-finite, mouth
 * outside (0,50], widening bottom, convex bottom corner,
 * chain longer than the layer perimeter, |Fexc| > 100):
 * the factor stands. */
function bottomNotchCorrection(
  rec: readonly number[],
  d: number,
  perim: number,
): { corr: number; envelope: number; trim: boolean } | null {
  if (!Array.isArray(rec) || rec.length !== 5) return null;
  const [w, x1, h1, x2, h2] = rec as [number, number, number, number, number];
  if (![w, x1, h1, x2, h2].every((v) => Number.isFinite(v))) return null;
  if (!(w > 0) || w > 50 || !(h1 > 0) || !(h2 > 0)) return null;
  if (x1 > w / 2 + 0.01 || x2 > w / 2 + 0.01) return null;
  if (x1 < -w / 2 - 0.01 || x2 < -w / 2 - 0.01 || !(x1 + x2 > 0)) return null;
  if (!(d > 0) || !Number.isFinite(d)) return null;
  type Pt = { x: number; y: number };
  const A: Pt = { x: w / 2, y: 0 };
  const B: Pt = { x: x1, y: -h1 };
  const C: Pt = { x: -x2, y: -h2 };
  const D: Pt = { x: -w / 2, y: 0 };
  const pts = [A, B, C, D];
  const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, y: a.y - b.y });
  const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, y: a.y + b.y });
  const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, y: a.y * k });
  const dot = (a: Pt, b: Pt): number => a.x * b.x + a.y * b.y;
  const cross = (a: Pt, b: Pt): number => a.x * b.y - a.y * b.x;
  const len = (a: Pt): number => Math.hypot(a.x, a.y);
  const segs = [0, 1, 2].map((i) => {
    const v = sub(pts[i + 1]!, pts[i]!);
    return { p1: pts[i]!, p2: pts[i + 1]!, u: mul(v, 1 / len(v)), l: len(v) };
  });
  const L = segs.reduce((s, x) => s + x.l, 0);
  if (L > perim + 0.01) return null;
  const turn = (u: Pt, v: Pt): number => Math.atan2(cross(u, v), dot(u, v));
  const west: Pt = { x: -1, y: 0 };
  const aA = turn(west, segs[0]!.u);
  const bB = turn(segs[0]!.u, segs[1]!.u);
  const bC = turn(segs[1]!.u, segs[2]!.u);
  const aD = turn(segs[2]!.u, west);
  if (!(aA > 0 && aA < Math.PI) || !(aD > 0 && aD < Math.PI)) return null;
  if (!(bB < 0 && bB > -Math.PI) || !(bC < 0 && bC > -Math.PI)) return null;
  const fExc = aA + aD + 2 * Math.tan(bB / 2) + 2 * Math.tan(bC / 2);
  if (!Number.isFinite(fExc) || Math.abs(fExc) > 100) return null;
  const n = segs.map((s) => ({ x: s.u.y, y: -s.u.x }));
  type Piece =
    | { kind: "line"; p1: Pt; p2: Pt }
    | { kind: "arc"; c: Pt; a0: number; a1: number };
  const pieceLen = (p: Piece): number =>
    p.kind === "line" ? len(sub(p.p2, p.p1)) : Math.abs(p.a1 - p.a0) * d;
  const piecePoint = (p: Piece, t: number): Pt =>
    p.kind === "line"
      ? add(p.p1, mul(sub(p.p2, p.p1), t))
      : {
          x: p.c.x + d * Math.cos(p.a0 + (p.a1 - p.a0) * t),
          y: p.c.y + d * Math.sin(p.a0 + (p.a1 - p.a0) * t),
        };
  const distSeg = (p: Pt, a: Pt, b: Pt): number => {
    const ab = sub(b, a);
    const t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / dot(ab, ab)));
    return len(sub(p, add(a, mul(ab, t))));
  };
  const distChain = (p: Pt): number => {
    let g = Infinity;
    for (const s of segs) g = Math.min(g, distSeg(p, s.p1, s.p2));
    // Mouth neighbour rays (y=0 outside the mouth span).
    g = Math.min(g, distSeg(p, A, { x: A.x + 1e6, y: 0 }));
    g = Math.min(g, distSeg(p, D, { x: D.x - 1e6, y: 0 }));
    return g;
  };
  const arcA: Piece = { kind: "arc", c: A, a0: Math.PI / 2, a1: Math.PI / 2 + aA };
  const arcD: Piece = { kind: "arc", c: D, a0: Math.PI / 2 - aD, a1: Math.PI / 2 };
  const guardRefuses = (arc: Piece, others: number[]): boolean => {
    if (arc.kind !== "arc") return true;
    const steps = Math.max(1, Math.ceil(Math.abs(arc.a1 - arc.a0) / (Math.PI / 36)));
    for (let k = 0; k <= steps; k++) {
      const p = piecePoint(arc, k / steps);
      let g = Infinity;
      for (const i of others) g = Math.min(g, distSeg(p, segs[i]!.p1, segs[i]!.p2));
      g = Math.min(g, distSeg(p, A, { x: A.x + 1e6, y: 0 }));
      g = Math.min(g, distSeg(p, D, { x: D.x - 1e6, y: 0 }));
      if (g < d - 0.05) return true;
    }
    return false;
  };
  const emitA = !guardRefuses(arcA, [1, 2]) && d / Math.cos(aA / 2) > d + 0.01;
  const emitD = !guardRefuses(arcD, [0, 1]) && d / Math.cos(aD / 2) > d + 0.01;
  const off = segs.map((s, i) => ({
    p1: add(s.p1, mul(n[i]!, d)),
    p2: add(s.p2, mul(n[i]!, d)),
  }));
  const lineInt = (p1: Pt, u1: Pt, p2: Pt, u2: Pt): Pt =>
    add(p1, mul(u1, cross(sub(p2, p1), u2) / cross(u1, u2)));
  const miterA = lineInt({ x: 0, y: d }, { x: 1, y: 0 }, off[0]!.p1, segs[0]!.u);
  const miterB = lineInt(off[0]!.p1, segs[0]!.u, off[1]!.p1, segs[1]!.u);
  const miterC = lineInt(off[1]!.p1, segs[1]!.u, off[2]!.p1, segs[2]!.u);
  const miterD = lineInt(off[2]!.p1, segs[2]!.u, { x: 0, y: d }, { x: 1, y: 0 });
  const intersections = (
    p: Piece,
    q: Piece,
  ): { tp: number; tq: number }[] => {
    const out: { tp: number; tq: number }[] = [];
    const push = (tp: number, tq: number): void => {
      if (tp > 1e-9 && tp < 1 - 1e-9 && tq > 1e-9 && tq < 1 - 1e-9) {
        out.push({ tp, tq });
      }
    };
    if (p.kind === "line" && q.kind === "line") {
      const d1 = sub(p.p2, p.p1);
      const d2 = sub(q.p2, q.p1);
      const den = cross(d1, d2);
      if (Math.abs(den) < 1e-12) return out;
      push(cross(sub(q.p1, p.p1), d2) / den, cross(sub(q.p1, p.p1), d1) / den);
      return out;
    }
    if (p.kind === "arc" && q.kind === "line") {
      return intersections(q, p).map((o) => ({ tp: o.tq, tq: o.tp }));
    }
    if (p.kind === "line" && q.kind === "arc") {
      const dv = sub(p.p2, p.p1);
      const f = sub(p.p1, q.c);
      const qa = dot(dv, dv);
      const qb = 2 * dot(f, dv);
      const qc = dot(f, f) - d * d;
      const disc = qb * qb - 4 * qa * qc;
      if (disc < 0) return out;
      for (const sgn of [-1, 1]) {
        const tp = (-qb + sgn * Math.sqrt(disc)) / (2 * qa);
        const pt = add(p.p1, mul(dv, tp));
        let rel = Math.atan2(pt.y - q.c.y, pt.x - q.c.x) - q.a0;
        while (rel > Math.PI) rel -= 2 * Math.PI;
        while (rel < -Math.PI) rel += 2 * Math.PI;
        push(tp, rel / (q.a1 - q.a0));
      }
      return out;
    }
    if (p.kind === "arc" && q.kind === "arc") {
      const dc = sub(q.c, p.c);
      const dist = len(dc);
      if (dist > 2 * d || dist < 1e-12) return out;
      const mid = mul(add(p.c, q.c), 0.5);
      const h = Math.sqrt(Math.max(0, d * d - (dist / 2) ** 2));
      const perp = { x: -dc.y / dist, y: dc.x / dist };
      for (const sgn of [-1, 1]) {
        const pt = add(mid, mul(perp, sgn * h));
        const tOf = (arc: Piece & { kind: "arc" }): number => {
          let rel = Math.atan2(pt.y - arc.c.y, pt.x - arc.c.x) - arc.a0;
          while (rel > Math.PI) rel -= 2 * Math.PI;
          while (rel < -Math.PI) rel += 2 * Math.PI;
          return rel / (arc.a1 - arc.a0);
        };
        push(tOf(p), tOf(q));
      }
      return out;
    }
    return out;
  };
  // Raw chain: guard-mirrored mouth joins, miter bottom joins.
  const raw: Piece[] = [];
  if (emitA) raw.push(arcA);
  raw.push({ kind: "line", p1: emitA ? off[0]!.p1 : miterA, p2: miterB });
  raw.push({ kind: "line", p1: miterB, p2: miterC });
  raw.push({ kind: "line", p1: miterC, p2: emitD ? off[2]!.p2 : miterD });
  if (emitD) raw.push(arcD);
  let crosses = miterA.x < miterD.x - 1e-9;
  for (let i = 0; i < raw.length && !crosses; i++) {
    for (let j = i + 2; j < raw.length; j++) {
      if (intersections(raw[i]!, raw[j]!).length) crosses = true;
    }
  }
  if (!crosses) {
    // Raw line pieces crossing a mouth neighbour's offset
    // span (the entry span runs to miterA, the exit from
    // miterD) self-intersect the loop.
    const entry: Piece = {
      kind: "line",
      p1: miterA,
      p2: { x: Math.max(A.x, miterA.x) + 1000, y: d },
    };
    const exit: Piece = {
      kind: "line",
      p1: { x: Math.min(D.x, miterD.x) - 1000, y: d },
      p2: miterD,
    };
    for (const p of raw) {
      if (p.kind !== "line") continue;
      if (intersections(p, entry).length || intersections(p, exit).length) {
        crosses = true;
      }
    }
  }
  const midBad = raw.some((p) => distChain(piecePoint(p, 0.5)) < d - 0.02);
  const trim = crosses || midBad;
  // Envelope form: candidate pieces split at crossings,
  // kept on the true offset boundary.
  const cand: Piece[] = [
    arcA,
    { kind: "line", p1: off[0]!.p1, p2: off[0]!.p2 },
    { kind: "line", p1: off[1]!.p1, p2: off[1]!.p2 },
    { kind: "line", p1: off[2]!.p1, p2: off[2]!.p2 },
    arcD,
  ];
  const splits: number[][] = cand.map(() => [0, 1]);
  for (let i = 0; i < cand.length; i++) {
    for (let j = i + 1; j < cand.length; j++) {
      for (const o of intersections(cand[i]!, cand[j]!)) {
        splits[i]!.push(o.tp);
        splits[j]!.push(o.tq);
      }
    }
  }
  const inQuad = (p: Pt): boolean => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
      const cr = cross(sub(pts[(i + 1) % 4]!, pts[i]!), sub(p, pts[i]!));
      if (Math.abs(cr) < 1e-9) continue;
      const s = Math.sign(cr);
      if (!sign) sign = s;
      else if (s !== sign) return false;
    }
    return true;
  };
  let kept = 0;
  // Entry/exit move only when a mouth arc's earliest/latest
  // kept piece misses the arc start/end: an arc split at a
  // crossing but kept on both sides still meets the mouth
  // neighbour at A.x / D.x, and pricing the inner split
  // point as the entry/exit double-counts ~mouth width
  // (verifier CC §5: trap [4,0.5,0.5,0.5,0.5] d 6.35 corr
  // +3.960 vs flown -0.026).
  let arcAEarliest = Number.POSITIVE_INFINITY;
  let arcDLatest = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < cand.length; i++) {
    const ts = [...new Set(splits[i]!.map((t) => Math.round(t * 1e12) / 1e12))].sort(
      (a, b) => a - b,
    );
    for (let k = 0; k + 1 < ts.length; k++) {
      const t0 = ts[k]!;
      const t1 = ts[k + 1]!;
      if (t1 - t0 < 1e-12) continue;
      const m = piecePoint(cand[i]!, (t0 + t1) / 2);
      if (distChain(m) < d - 0.02) continue;
      if (m.y < -0.01 && !inQuad(m)) continue;
      kept += pieceLen(cand[i]!) * (t1 - t0);
      if (i === 0) arcAEarliest = Math.min(arcAEarliest, t0);
      if (i === cand.length - 1) arcDLatest = Math.max(arcDLatest, t1);
    }
  }
  const entryX =
    arcAEarliest > 1e-9 && Number.isFinite(arcAEarliest)
      ? piecePoint(arcA, arcAEarliest).x
      : A.x;
  const exitX =
    arcDLatest < 1 - 1e-9 && Number.isFinite(arcDLatest)
      ? piecePoint(arcD, arcDLatest).x
      : D.x;
  const envelope = kept + (A.x - entryX) + (exitX - D.x) - L - fExc * d;
  if (trim) return { corr: envelope, envelope, trim };
  // Raw form: signed offset piece lengths (an inverted
  // piece flies as a detour stub, hence |.|), mouth arc /
  // miter-detour terms.
  const pieces = [
    emitA
      ? segs[0]!.l + d * Math.tan(bB / 2)
      : segs[0]!.l + d * (Math.tan(aA / 2) + Math.tan(bB / 2)),
    segs[1]!.l + d * (Math.tan(bB / 2) + Math.tan(bC / 2)),
    emitD
      ? segs[2]!.l + d * Math.tan(bC / 2)
      : segs[2]!.l + d * (Math.tan(bC / 2) + Math.tan(aD / 2)),
  ];
  const contribution =
    pieces.reduce((s, p) => s + Math.abs(p), 0) +
    (emitA ? aA * d : d * Math.tan(aA / 2)) +
    (emitD ? aD * d : d * Math.tan(aD / 2));
  return { corr: contribution - L - fExc * d, envelope, trim };
}

/** The outward-offset contour length, as generated:
 * offsetLoopAll(loop, +d) takes ROUND joins at convex corners
 * (the true parallel curve) and miter trim at concave corners,
 * so the length is perim + F*d with F = sum of convex line-line
 * turn angles + sum of concave 2*tan(theta/2) + arc sweeps.
 * The classifier's fields carry that sum exactly:
 * F = contour_sharp + contour_round - 2B + arcSweep, where B is
 * the 2*tan(theta/2) sum over contour_round_joins' convex
 * thetas (sharp sums 2*tan(theta/2) over every junction, round
 * sums theta + 2*tan(theta/2) over the convex line-line ones).
 * The fields merge by sum/concat, so F sums over merged loops.
 * A convex line-arc kink contributes theta flown but
 * 2*tan(theta/2) in sharp — an excess of 2*tan(theta/2) - theta
 * >= 0 — so F is capped at 2*pi*loops, the true bound (the
 * concave correction 2*tan(theta/2) - theta is <= 0; a
 * semicircular bite prices Steiner exactly under the cap).
 * The cap absorbs the kink excess only when no reflex corner
 * pulls F below it; contour_kink_joins_out (v426kinkfinish)
 * carries the outward emission window per kink junction, and
 * the excess is subtracted per junction whose window contains
 * d, before the cap (kinkL30: flown 154.892 at d = 3.175 vs
 * the miter factor's 154.966). Absent the field the miter
 * baseline stands — the old over-price, bounded by the cap.
 * Cap composition across excursion corrections
 * (v426gapcapcompose, lobegapband §4.2 — decision, no
 * mechanism): the gap-band, lobe-band (capAdj) and
 * channel (factorAfter) corrections each read this cap
 * from the raw factor independently, which composes
 * exactly on legit records — factorExc is always
 * negative (chain turn sum 0, concave terms read
 * 2*tan(theta/2) < theta) and the remainder
 * factorRaw - sum(factorExc) is the rest outline's
 * factor, at most the cap once kink excess is
 * subtracted above, so independent cap reads sum to
 * the single cumulative read (census: two/three-
 * excursion outlines, composed vs flown within the
 * lobe-knot residual, cap component 0). A stored est
 * whose kink excess was never subtracted (remainder
 * over cap by E) over-prices by at most E*d in
 * composition, never under — bounded conservative, so
 * no single cumulative cap read is threaded through
 * the corrections; pinned in
 * gap_cap_compose_census.test.ts.
 * A CONCAVE kink junction (turn -alpha < 0 next to an arc,
 * v426kinkconcavejunction, kinkfinish §4.2) emits no join
 * arc (cross < 0); the generator flies the miter trim of
 * the offset line/arc, and the sharp sum's linear
 * 2*tan(delta/2) term misses the trim's curvature residual
 * — third order in alpha, nonlinear in d/r. For a line
 * next to a convex arc of radius r the flown contour
 * exceeds the factor by, per junction,
 * t - (r+d)*psi + 2*d*tan(alpha/2) with
 * t = r*sin(alpha) - sqrt(r^2*sin^2(alpha)
 * + 2*r*d*(1-cos(alpha))) the offset line's trim point
 * along its direction and psi the offset arc's start-angle
 * shift (kinkNeg20 r4, both junctions: under 0.008 mm at
 * d 3.175, 0.024 at d 6.35; alpha <= 8deg bounds it at
 * 0.001/junction at d 3.175, alpha <= 20deg at 0.008).
 * A concave-arc (fillet) kink misses the other way
 * (filletNeg20 r6: over 0.017 at d 3.175, both junctions,
 * growing to 0.097 at d 5 as d approaches r, before the
 * d >= r vanish regime), an arc-arc kink under
 * by 0.006 (one junction, alpha 20, r4/r6, d 3.175), and
 * the same junction on the INWARD facing contour under by
 * 0.050 (kinkNeg20, d 3.175, estFacing — the larger form;
 * 0.236 at d 3.8, d approaching r 4, pinned in
 * est_profile_outer.test.ts). The residual is third-order
 * in alpha (alpha 2deg: under 0.0001 mm at d 3.175, both
 * junctions) and nonlinear in d (resid/d at alpha 20 r4
 * runs 0.0006 at d 0.5 to 0.0045 at d 10), so no linear
 * 2*tan(delta/2)-style factor can price it — an exact
 * descriptor must carry [alpha, r] and evaluate the trim
 * form above.
 * No descriptor is carried for any of these: a fresh-
 * classify census of all 16 bench profile outlines found
 * zero kink junctions of either sign (circles, line
 * polygons, tangent rounded rects), and a widened census
 * (v426kinkconcavedescriptor: five-job inputs + the 17
 * test-corpus STEPs, junction turns recomputed from seg
 * tangents — a concave kink emits no record, so record
 * emptiness alone cannot census it; detector validated on
 * synthetic kinkNeg/kinkPos/fillet shapes) found 48
 * arc-adjacent junctions, all tangent, zero concave and
 * zero convex kinks; stored bench job.json records carry
 * no kink fields at all. The residual's production delta
 * is zero and a field would be dead.
 * If a production outline ever carries one, the exact
 * form is an [alpha, r] record per junction priced by the
 * residual above before the cap (and its inward twin in
 * estFacing); until then the miter price is the bound,
 * pinned in est_profile_outer.test.ts.
 * The joins' dMax is the INWARD facing guard and never gates
 * here: outward joins emit even where dMax < d. Without the
 * fields (stored ests predating them), with contour_round > 0
 * but no joins (B unknown), or on a degenerate factor, the
 * fallback is Steiner PER LOOP — never once for a merged layer
 * (v426outersteiner: two rects flown 231.898 vs Steiner-once
 * 211.949; L40 flown 178.586 vs Steiner 179.949 vs the miter
 * 185.400 estFinish once charged). The factor cannot see an
 * offset trim, so rectangular notches carry a trim record
 * (contour_outer_notches [width, depth], v426trimrecord):
 * at d > width/2 the notch fills and the contour bridges
 * the mouth on the two mouth-corner arcs, shorter than the
 * factor by 2*depth + (pi-4)*d - E, E the bridge excess
 * over the mouth (2d*asin(min(w/2,s)/d) + max(0,w-2s) - w,
 * s = sqrt(2dh-h^2) when depth < d — the bridge then meets
 * the bottom offset segment — else the arcs meet each
 * other; U-notch4 flown 220.276 vs factor 257.209, model
 * 220.262 on rounded fields); at width >= 2d but depth < d
 * the flown contour exceeds the factor by (4-pi)*d (the
 * shallow-notch detour the trim keeps). Both corrections
 * are exact on the measured w x h grid (err <= 0.001 mm,
 * battery_v426trimrecord §0) and additive over notches
 * at every land gap measured (0.2..40 mm same-edge,
 * opposite, near-corner — v426trimnotchinteract §0)
 * EXCEPT filled+shallow: a notch that fills at d
 * switches the generator to the trimming offsetter for
 * the whole loop, and that path flies round mouth arcs
 * at a shallow notch (h < d <= w/2) where the plain
 * path flies the rectangular detour the (4-pi)d term
 * prices — over-pricing each shallow notch by
 * 2h + 2s - 2d*asin(s/d), s = sqrt(2dh - h^2) (h1 at
 * d3.175: 1.444 mm/contour, any gap or edge, per
 * shallow notch). The interaction subtracts that delta
 * when a valid record fills at d, single-loop layers
 * only: merged records concatenate across loops and a
 * filled notch on one loop does not switch another
 * loop's offset path, so merged layers keep the
 * additive price (bounded residual, delta per shallow
 * notch). Non-rectangular trim carries the general
 * channel record (contour_outer_channels
 * [mouth, length, factor, clearance],
 * v426nonrecttrimrecord): an excursion cut into a
 * straight edge (arc-bottom, unequal sides,
 * trapezoid/dovetail, hook/spiral channel, bulb
 * chamber) bridges its mouth once d > mouth/2 and d
 * reaches the void clearance, and the flown contour
 * replaces the excursion with the mouth segment plus
 * the two mouth-corner arcs — correction
 * -(length-mouth) - factor*d + bridge excess, the
 * factor term read through the 2pi cap (hook flown
 * 220.276 vs factor 279.861, spiral 220.276 vs 362.410,
 * arc-bottom 220.276 vs 258.232 at d 3.175; probe grid
 * bridged exact at/above clearance). Below the
 * clearance a chamber/elbow lobe survives and the
 * factor price stands (bulb clearance 7.176: lobe
 * flown +42.927 over bridged at d 3.175, exact bridged
 * at d 7.2); a bridging channel switches the loop to
 * the trimming offsetter like a filling notch, so the
 * shallow-notch interaction delta subtracts beside it
 * too. A non-record trim trigger (V-notch miter/spike
 * regimes, narrowing-bottom partial trim) likewise
 * leaves the shallow delta unsubtracted.
 * A short mixed segment (contour_short_segments [length],
 * v426shortsegmentrecord, trimnotchpairinteract §4.1) —
 * a line segment R between concave/convex right-angle
 * corners, recorded-notch sides/lands excluded at the
 * source — flies over the factor when R < d: the plain
 * path replaces the mouth arc + tread offset (R-d) with
 * the wall extension + tread, excess (2-pi/2)d constant
 * in R (L-step R0.01..3 err -1.363 at d 3.175, R = d
 * exact, mirror/staircase/tab additive, d sweep exact);
 * in the last 0.05 mm below d the generator keeps the
 * near-vanishing offset segment and the excess reads
 * 2(d-R) instead (R3.14 err -0.070). A filling notch on
 * the same single loop switches to the trimming
 * offsetter, whose bridge arc extends to the riser
 * offset line: excess E1(R) = d*acos((d-R)/d) - (pi/2)d
 * - R + 2d - d*sin(acos((d-R)/d)) (filled-elsewhere R1
 * err -0.641, grid exact), the wide-deep land form.
 * Merged layers keep the plain price like the shallow
 * delta (records concatenate across loops; a filled
 * notch sharing the loop over-prices by plain - E1(R)
 * <= 0.429d, bounded). Adjacent short segments / a short
 * notch land compose only approximately (resid within
 * ~1.01 mm at d 3.175 on the measured grid — the land
 * correction owns the land segment at stack). Degenerate
 * records (non-positive/non-finite/non-array) price
 * nothing; absent field prices the factor.
 * delta unsubtracted.
 * Elbow/chamber lobe band (v426elbowlobeband,
 * nonrecttrimrecord §4.1): a non-rectangular excursion
 * whose void clearance exceeds mouth/2 (hook, spiral,
 * bulb chamber, dovetail) bridges at d > mouth/2 but a
 * void lobe survives until d reaches the clearance, and
 * the factor over-prices the whole band (hook s6 flown
 * 226.540 vs factor 275.861 at d 3.175; bulb 263.204 vs
 * 286.498; spiral d 2.05 lobe 22.849). contour_outer_lobes
 * [mouth, chain, factorExc, clearance, d0, lobe0, ...]
 * carries lobe-perimeter knots sampled from the
 * generator's erosion of the void extended past the
 * mouth; in the band d0 = mouth/2 + 0.02 <= d <
 * clearance the correction is (chain - mouth) +
 * factorExc*d - E - lobe(d), E the bridge excess, read
 * through the 2pi cap on the first applied record, and
 * clamped so the record never prices above the factor.
 * At d >= clearance it prices nothing — the bridged
 * regime is the channel record's gate
 * (v426nonrecttrimrecord contour_outer_channels),
 * disjoint by construction; below d0 (the offsetter's
 * pinch band) and absent/hostile records price the
 * factor. A lobe-band bridge switches the loop to the
 * trimming offsetter like a filled notch, so the
 * filled+shallow delta applies (bulb+shallow flown
 * 263.760 exact with delta; hook+shallow resid 0.100).
 * Adjacent short segments compose sub-additively
 * (contour_stair_treads / contour_land_risers,
 * v426stairtreadcompose, shortsegmentrecord §4.1): a stair
 * tread between two risers is itself a short mixed segment,
 * so riser+tread+riser records sum to three plain excesses
 * where the flown contour carries two (R1 g1 excess 2.725
 * at d 3.175 at every tread 0.01..30, mirror/CW same; a
 * 3-riser stair carries 3 plain). The convex-shared
 * riser/tread pair flies one plain — max(form(riser),
 * form(tread)) — and the concave-shared riser caps at
 * 2(d - riser) once per run (R3 g1 excess plain + 0.35 =
 * 1.713; 3-riser R3 excess 3.075, the cap once). On the
 * trimming path the same target reads in E1 forms
 * (filled-elsewhere stair R1 g1 excess over the filled
 * bridge 1.430 vs target 2*E1(1) = 1.282, resid bounded
 * 0.15 on the measured grid). A wide-deep notch land +
 * short riser pair flies min(plain(land) + plain(riser),
 * plain + 2(d - max(land, riser))) on the plain path
 * (land 3 + riser 1 excess 1.713, land 1 + riser 1 exact
 * at 2 plain, channel pairs additive per side); filled /
 * shallow / trim-path land pairs keep the additive price
 * (resid bounded 0.35 on the measured grid — the
 * interaction form there is the trimming offsetter's, not
 * a closed form in land/riser). Each record prices its
 * composed target NET of predecessor records already
 * pricing its segments (contour_short_segments lengths /
 * notch land tuples are consumed from a pool), so the
 * net is the same standalone and at stack and the land
 * correction is never double-charged; absent/hostile
 * records price nothing. Detour spikes where the plain
 * offsetter flies a self-intersecting loop (land/riser
 * both near d, excess up to plain + 2(d - max) above the
 * target on the measured grid) stand as the bounded
 * residual — the validity boundary is the generator's,
 * not a function of land/riser alone.
 * notch). Non-rectangular trim carries the channel
 * record (v426nonrecttrimrecord, bridged at d >= its
 * ceil3 clearance) and the lobe record
 * (v426elbowlobeband, bridged+lobe at d < its floor3
 * clearance); between the two clearances the flown
 * contour is bridged-exact while both gates price the
 * factor (hook6 gap [3.479, 3.609) over by 54.3 mm
 * contour at d 3.5, bulb [7.142, 7.176) by 59.7,
 * spiral [2.342, 2.455) by 144.1), so a matching
 * channel+lobe pair prices the bridged form inside
 * the gap band only (v426lobegapband, forms at the
 * correction site) — sibling-gated cells on both
 * sides byte-identical, no double correction at
 * either seam, and a gap bridge triggers the
 * filled+shallow delta like a filled notch. The
 * pinch band w/2 < d < w/2 + 0.02 stays factor
 * (unbridged, then a generator spike at w/2 + 0.01,
 * bridged+lobe only by w/2 + 0.019). A non-record
 * trim trigger likewise leaves the shallow delta
 * unsubtracted.
 * Stored-bench decision (v426storedestfallback census, pinned
 * in stored_est_fallback.test.ts): all 16 stored PROFILE_THRU
 * ests lack the contour fields (loop_count 1 throughout), and
 * the fallback is exact on 15 of them (flown factor F = 2*pi
 * within 0.0006 — circles / round-join outlines); the sole
 * deviant, eight_parts P01 (F = 5.854), over-prices by
 * 1.363 mm per traversal, -0.2 s rounded on every eight_parts
 * plan if backfilled, 0.0 s on the other four jobs. That bound
 * does not justify re-classifying the read-only bench fixtures
 * for the contour fields alone — the fallback stands as the
 * stored-job price, and if the fixtures are ever regenerated
 * (parent-owned) the fields arrive with them and the
 * eight_parts replan pins re-pin by the measured -0.2 s.
 * Concave-arc vanish (v426concavearcvanish, kinkfinish §4.1):
 * a concave arc (theta < 0, centre outside) has offset radius
 * r-d outward, so past d = r it drops and its neighbours
 * miter-trim — the local term theta*d becomes
 * 2*tan(theta/2)*d + (theta-2*tan(theta/2))*r, continuous at
 * d = r (the mirror of estFacing's convex vanish). Subtract
 * (theta-2*tan(theta/2))*(d-r) per such arc, after the cap
 * (the cap absorbs convex-kink excess, not the vanish:
 * tangent fillet90 reads F = 2*pi exactly and corrects exact
 * — flown 205.173 at d = 6.35 vs factor 207.013 for an r2
 * fillet, corrected 205.145 on rounded fields; sweep over
 * tangent fillets phi 30-150deg resid 0.0000). A kinked
 * concave arc's exact term also carries its junction deltas
 * and a pre-vanish trim, so the correction is approximate
 * there (improves every probed case at d <= 6.35, the
 * largest standard tool radius; kink45 stays trim-dominated
 * +3.65 at d = 6.35). |theta| >= pi (semicircular bite) is
 * excluded: 2*tan(theta/2) is unbounded and the generator
 * trims the filled bite — that over-price stands.
 * Interaction
 * (v426trimmergedloopnotch, trimnotchinteract §4.1): a
 * notch that fills at d switches its loop to the trimming
 * offsetter, which flies round mouth arcs at a shallow
 * notch on the SAME loop instead of the rectangular detour
 * the (4-pi)*d correction prices — over-price per shallow
 * notch delta = 2h + 2s - 2d*asin(s/d), s = sqrt(2dh-h^2)
 * (<= (4-pi)*d). On a merged layer (contours > 1) the
 * record's loop tag ([w, h, loop], merge-offset by
 * mergeLayerEstimate) proves same-loop vs split: delta
 * subtracts per shallow notch whose loop also carries a
 * valid filled record. All-or-nothing — any valid
 * untagged/bogus-tagged record keeps the additive price
 * for every notch (stored merged ests unchanged).
 * Single-loop layers are trimnotchinteract's form (delta
 * whenever a valid record fills, tags or not); this
 * correction is merged-only so the two never double-count.
 * Symmetric V-notches carry their own record
 * (contour_outer_v_notches [width, depth],
 * v426trimvnotch): with a = width/2, L = hypot(a, depth),
 * phi = atan2(depth, a), the mouth join arcs gouge the
 * opposite slope once d nears a (the generator's sampled
 * guard, mirrored below against the opposite slope), so
 * the raw loop keeps the mouth miters — longer than the
 * factor by 2*(2*tan(phi/2) - phi)*d while the apex miter
 * stays behind the mouth miters (d <= L/(tan(phi) -
 * tan(phi/2))), and by -4L + (4*tan(phi) - 2phi)*d once
 * it passes them and the loop flies a spike over the
 * mouth (V4x10 flown 227.303 vs factor 213.316 at
 * d 3.175). Past the apex miter's join tolerance
 * (d*tan(phi) - L > 2d + 5) the raw loop self-intersects
 * and the split path bridges the mouth on the two mouth
 * arcs: correction -2L + 2d*(asin(a/d) - phi + tan(phi))
 * (V4x20 flown 220.275 vs factor 201.990). The same
 * bridge prices a guard-passing notch whose offset
 * slopes vanish (d >= L*a/depth, shallow wide V at large
 * d). Guard-passing otherwise prices the factor exactly.
 * Measured on a 1248-cell w x h x d grid: 1238 cells
 * within 0.01 mm; the exceptions are the crossed-spike
 * T-touch float flip to the bridge (7 cells) and the
 * vanishing-slope bridge chord (3 cells, err <= 0.264).
 * Other non-rectangular trim (arc bottom, unequal sides,
 * spiral/hook) carries the general channel record
 * (contour_outer_channels, v426nonrecttrimrecord).
 * Unequal V-notches ([width, depth, minArm],
 * v426unequalvtrim) price the same regimes from the
 * arm split: per-mouth guard against the opposite
 * slope, local raw-path reconstruction (mouth arc or
 * miter + offset slopes to the apex miter), bridge
 * past the apex join tolerance — uneqV w4 h20 a1=1
 * flown 221.583 vs factor 209.190 at d 2.5 (spike
 * band), bridged 220.276 vs 201.884 at d 3.175.
 * Other non-rectangular trim (arc bottom, spiral/hook)
 * carries no record and prices the factor — that
 * residual stands.
 * Bottom-notch excursions (contour_outer_bottom_notches
 * [mouth, x1, h1, x2, h2], v426shallowbottomtrim) carry
 * the three-line-seg chain whose bottom offset interacts
 * with the mouth: the narrowing trapezoid partial-trims
 * below mouth fill once d passes the void's inscribed
 * clearance (mouth4 bot2 h20 flown 227.402 vs factor
 * 246.813 at d 1.5875, bridged by d 2.5), the shallow
 * unequal-side notch keeps the mouth miters where the
 * mouth-arc gouge guard refuses (w20 h1/3 flown (4-pi)*d
 * over the factor at d 3.175), and the shallow filled
 * bridge meets the bottom offset under the pure mouth
 * bridge (w12 h1/3 flown 2.662 under it at d 6.35).
 * bottomNotchCorrection prices the chain's own offset
 * form from the record — guard-mirrored mouth arcs /
 * miter detour while the raw chain stands, the trimmed
 * envelope (valid offset pieces split at crossings) once
 * it self-intersects — as a correction to the factor's
 * chain share L + Fexc*d, after the cap like the notch
 * corrections. A trimming bottom notch (or a filled
 * rectangular notch) switches a single-loop outline to
 * the trimming offsetter: shallow rectangular notches
 * take the filled+shallow delta and every bottom notch
 * prices its envelope form (measured exact on the
 * two-excursion probes, battery §0); merged layers keep
 * the per-record form (same-loop unknown, additive
 * residual). Arc-bottom / spiral / hook trim carries no
 * record here and prices the factor — that residual
 * stands (the channel family).
 * Land interaction (v426trimnotchpairinteract): mouth
 * land to concave step corner shorter than d flies over
 * additive price (forms at correction site).
 * A semicircular bite
 * (theta = -pi in contour_arcs, v426concavearcbite,
 * concavearcvanish §4.1) drops its arc at d >= r: the
 * seg-sum flown falls pi*r - d*atan2(2r,d) under the cap
 * price (10.172 mm at d = r = 5, 9.326 at d = 6.35), but
 * contourMoves flies the gap chord to the next seg's end,
 * so the moves over-price is ~4.46 mm at both radii. The
 * term subtracted per such arc is the long-neighbour moves
 * limit (pi-2)*r - d*atan2(2r,d) + 2*r*d/hypot(2r,d)
 * (4.644 at d = r = 5, 4.687 at d = 6.35), after the cap;
 * theta is windowed to [-pi-0.01, -pi] (classifier rounding
 * reads -3.142) so it stays disjoint from the concave-arc
 * vanish term's -pi < theta < 0; a hook arc past the
 * window prices the bounded term below. Angled/slanted mouths and reflex elsewhere
 * keep a positive residual — the sweep improves every
 * probed case (162/162, worst under 0.616 mm on a 2 mm west
 * neighbour, battery_v426concavearcbite §0).
 * Hook concave arc (v426hookarcbite, concavearcbite
 * §4.1): past the bite window (theta < -pi-0.01, phi =
 * -theta in (pi, 2pi]) the factor is exact until the mouth
 * closes, then over by a perim-scale amount set by the
 * neighbour wall length the [theta, r] record does not
 * carry (hook270 over 45.710 at d = 5, keyhole270 wall15
 * 45.709, wall25 65.7, zero-wall socket270 15.740). The
 * bounded term is the zero-wall socket form at d >= r —
 * arc length removed, bridge join arc + gap chord flown
 * instead: subtract phi*r - chord - d*atan2(chord, d) +
 * chord*d/hypot(chord, d), chord = 2r*sin(phi/2), after
 * the cap. At phi = pi it is the bite term (pi-2)r -
 * d*atan2(2r, d) + 2rd/hypot(2r, d) exactly, so the
 * windows join continuously (the bite window itself is
 * the sibling slice's). Sweep 51 shapes x d <= 6.35:
 * 334 cases with term > 0, improves 334, worsens 0, worst
 * under -0.538 (two sockets gap2), worst residual over
 * +50.167 (keyhole wall25 — wall length stands). d < r
 * keeps the factor: mouth closure is neighbour-dependent
 * and diverging mouths are exact there. Bogus arcs
 * (theta past -2pi, r <= 0 / non-finite) price nothing.
 *
 * Semicircular bite, exact form (v426arcbitemouth,
 * concavearcbite §4.2): contour_arc_bites carries the
 * per-arc neighbour record [r, turnA, turnB, L1, L2,
 * farPrev, farNext] contourFactors emits for a bite with
 * line neighbours/far neighbours. At r <= d <= 2r the
 * correction is the local factor contribution
 * (L1+L2+pi*r + (2tan(turnA/2)+2tan(turnB/2)-pi)d, plus
 * the cap adjustment (min(F,2pi*loops)-F)d once) minus
 * the flown local chain, replicated from offsetLoopRaw:
 * offset neighbour lines miter-trim at their intersection
 * when it lands on both offset segs within the generator
 * join tolerance 2d+5 (angled mouths), else a join arc at
 * the entry mouth (radius d, to the direction of the next
 * offset line's start) plus the moves diagonal to the
 * next line's far end (flat/slanted mouths; a short west
 * neighbour shortens the diagonal). Reflex far junctions
 * trim the neighbour far ends by d*tan(far/2); the rest
 * factor already counts that trim, so the boundary shift
 * is added back (sNext - sPrev). Exact on the sweep
 * (20 shapes x d in [r, 2r], resid <= 0.001 mm, battery
 * §0); past 2r the bound stands (rest-of-outline trims
 * dominate there — stairBite resid -12.7 at d = 10.25).
 * A record with no matching contour_arcs bite entry, or
 * hostile values (non-finite, r/L <= 0, |turn| near pi),
 * prices nothing — the factor/bound stands. Composition:
 * the bounded bite term (v426concavearcbite, awaiting
 * stack) is gated to bites WITHOUT an applying record (radius-multiset match), or the
 * recorded bite subtracts twice.
 *
 * Bite chains (v426twobiteshared, arcbitemouth §4.3):
 * contour_arc_bite_chains carries the shared-line
 * decomposition for two bites sharing a neighbour line
 * (factor over flown 7.401 at d6.35, r3+r5 shared32), a
 * bite with a tangent arc neighbour (convex R8 over
 * 7.180), and a tangent arc past the neighbour line
 * (concave R8 over 4.392) — the forms a single-bite
 * neighbour record cannot carry. The correction is the
 * local factor contribution (element lengths, arc sweeps
 * theta*d, internal junction 2tan(turn/2)d, plus the cap
 * adjustment (min(F,2pi*loops)-F)d once) minus the flown
 * local chain, replicated from offsetLoopRaw's joins
 * between the kept offset elements in moves-length
 * semantics; reflex far junctions shift the boundary by
 * d*tan(far/2), added back as sNext-sPrev (the
 * arcbitemouth convention). Exact on the sweep (14 shapes
 * x d step 0.25, resid <=0.0001 at rMax <= d <= 2*rMax;
 * a concave arc element only while d <= R, before its
 * vanish term fires — past R the vanish term stands
 * alone). Below rMax and past 2*rMax the factor/bound
 * stands. A record with no matching contour_arcs entries,
 * a kinked arc junction, an arc-both-sides bite, or
 * hostile values prices nothing. Composition: the cap
 * adjustment is counted once across bite mechanisms, and
 * the bounded bite term (v426concavearcbite) gates to
 * bites without a valid matched chain record (radius-
 * multiset match, recorded below), or a recorded bite
 * subtracts twice.
 * Arc-both bite record
 * (v426arcneighbourbite, twobiteshared §4.2): a bite
 * with tangent convex arc neighbours on both sides
 * carries contour_arc_bite_both [r, thetaPrev, Rprev,
 * thetaNext, Rnext]; at d >= r the bite drops and the
 * offset neighbour arcs (Rprev+d, Rnext+d; centres
 * Rprev+2r+Rnext apart) trim at their outer
 * circle-circle intersection, phiPrev/phiNext the trim
 * angles off the mouth line — flown local
 * (Rprev+d)(thetaPrev-phiPrev) +
 * (Rnext+d)(thetaNext-phiNext) against the local factor
 * thetaPrev*Rprev + pi*r + thetaNext*Rnext +
 * d(thetaPrev-pi+thetaNext), T(r) = 0. Subtract T per
 * record at r <= d <= 2r while phi <= theta on both
 * sides (past that the trim leaves the arc span and the
 * boundary line trims instead — the bound stands), cap
 * adjustment (factor-Func)d counted once however many
 * records apply, and only when the total correction is
 * positive. R8+r5+R6: factor over flown 7.835 at d6.35
 * / 10.997 at d10, T resid <= 0.017 over the 233-case
 * radii-triple sweep (the trimming offsetter chords the
 * trimmed arcs). Records must consume matching
 * contour_arcs entries (bite + both neighbours, within
 * rounding) and pass hostile guards, else price
 * nothing; stored layers without the record keep the
 * bound byte-identical. Composition: gate any bounded
 * bite term (concavearcbite) to bites WITHOUT this
 * record, and count the cap adjustment once across
 * bite mechanisms, or a recorded bite subtracts twice;
 * line-neighbour (arcbitemouth) and chain
 * (twobiteshared) records are disjoint by emission.
 * Hook/keyhole neighbour wall, exact form
 * (v426hookneighbourwall, hookarcbite §4.1):
 * contour_arc_hooks carries the per-arc neighbour record
 * [phi, r, turnA, turnB, L1, L2, farPrev, farNext]
 * contourFactors emits for a hook arc (theta in
 * [-2pi, -pi-0.01)) with line neighbours/far neighbours.
 * At r <= d <= 6.35 (the largest standard tool radius)
 * the correction is the local factor contribution minus
 * the flown bridge, measured on a reconstructed local
 * loop (far rays extended, closure far on the material
 * side) offset by the generator's own offsetLoopAll:
 * corr = perimLocal + FuncLocal*d - movesLocal, plus the
 * cap adjustment (min(F,2pi*loops)-F)d once. The bridge
 * form varies with the neighbour geometry (socket join
 * arc + moves diagonal, keyhole walls trimmed whole to
 * the far-corner arcs, converging walls miter/split) —
 * no closed form in the record fields covers all three,
 * so the estimator replicates the generator on the local
 * loop, memoised per record+d. Production-path sweep
 * (fix round: classifier fields at 3 dp, record full
 * precision, estProfile delta vs flown offsetLoopAll;
 * 52 shapes / 249 cases, phi 190-350, walls 0.1-25,
 * angled/radial/kinked, r 1-6.35, d in [r, 6.35]):
 * worst resid +1.129 mm (walls10L10 d = 6.35 — the
 * local loop takes the split path at d ~6.3 while the
 * flown diagonal lands on the far-corner arc; the
 * record carries no far-next geometry), every other
 * case <= 0.034 mm. (The original 0.004 claim was the
 * unrounded local model, not the production path —
 * verifier §5.) Past 6.35 the
 * bound stands (rest-of-outline trims dominate there —
 * walls10 resid 18.5 at d = 8); d < r mouth-closed stays
 * unpriced (closure d is neighbour-dependent and
 * diverging mouths are exact there). A record with no
 * matching contour_arcs hook entry, or hostile values
 * (non-finite, phi outside (pi+0.01, 2pi], r/L <= 0 or
 * implausibly large, |turn| near pi), prices nothing —
 * the factor/bound stands. Composition: the socket term
 * (v426hookarcbite, awaiting stack) must gate to hooks
 * WITHOUT a record (match by phi/r multiset, as here) or
 * the recorded hook subtracts twice; the bite windows
 * (concavearcbite/arcbitemouth) are disjoint in theta.
 * Mouth-closed d<r (v426mouthclosedbite, hookarcbite §4.2):
 * a canonical socket/keyhole mouth (contour_arc_mouths
 * [theta, r, w], theta < -pi) closes at d = a = r*sin(phi/2),
 * phi = -theta, when the mouth vertices' join circles collide;
 * past a the trim drops the walls and flies a bridge (the two
 * join arcs meeting over the mouth, excess 2d*asin(a/d) - 2a
 * over the chord) plus an inner lobe (offset arc phi*(r-d)
 * and two join arcs of sweep beta, cos(beta) =
 * (a^2 + h*sqrt(d^2-a^2))/(r*d), h = -r*cos(phi/2)). Against
 * the capped factor the over-price is exactly
 * S + 2w, S = phi*d - 2d*(asin(a/d) + beta) — S(a) = 0,
 * S(r-) = 2r(phi-pi) beside the hook term at d >= r (sibling
 * window, disjoint) — less a 0.02 mm margin for the trim's
 * polygon chord deficit (108-case canonical sweep, worst
 * S+2w-over 0.0051). The gate d > a+0.02 skips the artefact
 * band just past closure, where the trim flies a duplicate
 * lobe (over -11.9 at a+0.01, socket270) and the factor
 * already under-prices. No [theta, r]-only term can price
 * this: the same [-4.712, 5] reads over 0 (keyhole wall15,
 * d=3.175, mouth open), 31.282 (kinked hook, d=3.175,
 * neighbour-set closure, no record), 7.785 (socket, d=4),
 * 37.787 (keyhole wall15, d=4) — the record carries the wall
 * the arc entry cannot. A record must consume a matching
 * contour_arcs entry (theta/radius within 0.01) and pass the
 * hostile guards (finite, phi in (pi+0.01, 2pi-0.01), r > 0,
 * 0 <= 2w < perim) or it prices nothing; absent record keeps
 * the factor bound byte-identical. */
/** Hook local-loop correction (v426hookneighbourwall): the
 * local factor over-price perimLocal + FuncLocal*d minus
 * the flown moves of the reconstructed local loop at
 * offset d, or null when the local loop forms no single
 * lobe. Memoised per record+d — the offset replication is
 * the estimator's only generator call, and planning asks
 * the same (record, tool radius) many times.
 *
 * Ensemble form (fix round): the bridge topology (join
 * arc + diagonal vs miter) is decided by a discriminant
 * that is exactly zero for the socket form
 * (turnA = turnB = phi/2 — the offset neighbour line is
 * tangent to the join circle), so reconstruction float
 * noise flips it either way even from a full-precision
 * record (socket190/320 reconstruct miter, flown arc;
 * socket225/270 reconstruct arc, a 3-6 dp record flips
 * them miter). The flown form at the tangency is the
 * arc+diagonal, whose correction is the smaller of the
 * two forms, so near the tangency
 * (|turnA + turnB - phi| < 0.02, the socket family)
 * the correction is the minimum over the record and
 * its antisymmetric mouth-turn perturbations
 * (turnA +/- 1e-4, turnB -/+ 1e-4 — antisymmetric
 * because a symmetric perturbation flips the socket
 * form miter; the pair cancels the tan derivative to
 * first order). Away from the tangency the base record
 * prices alone: a converging-walls bridge
 * (walls-30L25) also flips under the perturbation, to
 * the wrong form 36 mm off, so the ensemble must not
 * range there. The one exception is a base lobe in the
 * split-path polyline form (hundreds of chord segs)
 * where a perturbed member reads single-path — the
 * closure degeneracy at an exact-integer far-ray
 * length (walls60L10 d = 5, walls10L10 d = 6.25 on a
 * rounded record) — there the single-path member
 * prices; a genuine split-path bridge (keyhole190,
 * converging walls: all members polyline) keeps the
 * base. The far-ray length carries a +0.37 offset so
 * an exact-integer L1+L2+4d+20 cannot put the closure
 * vertex on a tangency of its own. */
const hookCorrectionCache = new Map<string, number | null>();
function hookLocalCorrection(
  rec: [number, number, number, number, number, number, number, number],
  d: number,
): number | null {
  const key = `${rec.join(",")}|${d.toFixed(4)}`;
  const hit = hookCorrectionCache.get(key);
  if (hit !== undefined) return hit;
  if (hookCorrectionCache.size > 256) hookCorrectionCache.clear();
  const base = hookLocalCorrectionOnce(rec, d);
  const nearTangency = Math.abs(rec[2] + rec[3] - rec[0]) < 0.02;
  let out: number | null = base?.corr ?? null;
  if (nearTangency || base === null || base.segs > 40) {
    const members: { corr: number; segs: number }[] = base ? [base] : [];
    for (const eps of [1e-4, -1e-4]) {
      const perturbed = [...rec] as typeof rec;
      perturbed[2] += eps;
      perturbed[3] -= eps;
      const member = hookLocalCorrectionOnce(perturbed, d);
      if (member !== null) members.push(member);
    }
    const singlePath = members.filter((m) => m.segs <= 40);
    if (nearTangency) {
      const pool = singlePath.length > 0 ? singlePath : members;
      out = pool.length > 0 ? Math.min(...pool.map((m) => m.corr)) : null;
    } else if (base === null || (base.segs > 40 && singlePath.length > 0)) {
      const pool = singlePath.length > 0 ? singlePath : members;
      out = pool.length > 0 ? Math.min(...pool.map((m) => m.corr)) : null;
    }
  }
  hookCorrectionCache.set(key, out);
  return out;
}
function hookLocalCorrectionOnce(
  rec: [number, number, number, number, number, number, number, number],
  d: number,
): { corr: number; segs: number } | null {
  const [phi, r, turnA, turnB, L1, L2, farPrev, farNext] = rec;
  type V = { x: number; y: number };
  const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y });
  const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y });
  const mul = (a: V, k: number): V => ({ x: a.x * k, y: a.y * k });
  const rot = (u: V, a: number): V => ({
    x: u.x * Math.cos(a) - u.y * Math.sin(a),
    y: u.x * Math.sin(a) + u.y * Math.cos(a),
  });
  const left = (u: V): V => ({ x: -u.y, y: u.x });
  // Local frame: arc entry A at the origin, entry tangent
  // +x, centre right of it (concave CW arc), exit B after
  // the phi sweep; neighbours and far rays from the turns.
  const A: V = { x: 0, y: 0 };
  const tA: V = { x: 1, y: 0 };
  const rA = left(tA);
  const O = sub(A, mul(rA, r));
  const rB = rot(rA, -phi);
  const B = add(O, mul(rB, r));
  const tB: V = { x: rB.y, y: -rB.x };
  const u1 = rot(tA, -turnA);
  const Ep = sub(A, mul(u1, L1));
  const uf1 = rot(u1, -farPrev);
  const u2 = rot(tB, turnB);
  const Xp = add(B, mul(u2, L2));
  const uf2 = rot(u2, farNext);
  const F = L1 + L2 + 4 * d + 20.37;
  const S = sub(Ep, mul(uf1, F));
  const T = add(Xp, mul(uf2, F));
  // Closure direction: from the mouth midpoint toward the
  // arc centre and beyond — the material side. (Averaging
  // the far-ray left normals degenerates when the far
  // directions oppose, the socket form.)
  let ld = sub(O, mul(add(A, B), 0.5));
  const ldLen = Math.hypot(ld.x, ld.y);
  ld = ldLen < 1e-6 ? left(u1) : mul(ld, 1 / ldLen);
  const C = add(mul(add(S, T), 0.5), mul(ld, F));
  const line = (p1: V, p2: V): Seg => ({ kind: "line", p1, p2 });
  const segs: Seg[] = [
    line(S, Ep),
    line(Ep, A),
    { kind: "arc", c: O, r, a0: Math.atan2(rA.y, rA.x), a1: Math.atan2(rB.y, rB.x), ccw: false },
    line(B, Xp),
    line(Xp, T),
    line(T, C),
    line(C, S),
  ];
  const lobes = offsetLoopAll({ layer: "", segs, closed: true }, d);
  if (lobes.length !== 1) return null;
  let moves = 0;
  const lobe = lobes[0]!;
  let cur = segStart(lobe[0]!);
  for (const s of lobe) {
    if (s.kind === "line") {
      moves += Math.hypot(s.p2.x - cur.x, s.p2.y - cur.y);
      cur = s.p2;
    } else {
      let sweep = s.ccw ? (s.a1 - s.a0) % (2 * Math.PI) : (s.a0 - s.a1) % (2 * Math.PI);
      if (sweep < 0) sweep += 2 * Math.PI;
      if (sweep === 0) sweep = 2 * Math.PI;
      moves += s.r * sweep;
      cur = segEnd(s);
    }
  }
  const segLen = (p1: V, p2: V): number => Math.hypot(p2.x - p1.x, p2.y - p1.y);
  const perimLocal =
    segLen(S, Ep) + L1 + phi * r + L2 + segLen(Xp, T) + segLen(T, C) + segLen(C, S);
  const dir = (p1: V, p2: V): V => mul(sub(p2, p1), 1 / segLen(p1, p2));
  const turnOf = (u: V, v: V): number =>
    Math.atan2(u.x * v.y - u.y * v.x, u.x * v.x + u.y * v.y);
  const dTC = dir(T, C);
  const dCS = dir(C, S);
  // FuncLocal: mouth sharp + arc sweep, line-line junctions
  // at far/closure vertices netting theta when convex
  // (sharp + round - 2B) and 2*tan(theta/2) when reflex.
  let funcLocal = -phi + 2 * Math.tan(turnA / 2) + 2 * Math.tan(turnB / 2);
  for (const t of [turnOf(dCS, uf1), farPrev, farNext, turnOf(uf2, dTC), turnOf(dTC, dCS)]) {
    funcLocal += t > 0 ? t : 2 * Math.tan(t / 2);
  }
  const corr = perimLocal + funcLocal * d - moves;
  return Number.isFinite(corr) ? { corr, segs: lobe.length } : null;
}

/** Pre-vanish bite mouth (v426asymmouthjoin, arcbitemouth
 * §4.4+§4.5): at d < r the bite arc survives (offset
 * radius r-d) and each mouth junction with turn in
 * [0, pi) flies a join arc of sweep = turn (turn 0 is
 * tangent, no arc), so flown = factor -
 * d*sum(2tan(turn/2)-turn) - (F-FuncRaw)d over the
 * contour_arc_bites records, the cap adjustment counted
 * once and FuncRaw taken BEFORE the kinkJoinsOut excess
 * (whose window already prices the same mouth excess at
 * d <= r/2 for a pi/2 mouth — netting it here would
 * double-subtract). Stair turnB=0 over-prices 1.363 mm at
 * d 3.175 r5 (Func 5.854 under the cap, reflex corners
 * elsewhere); a symmetric mouth in a rect is exact (the
 * cap absorbs the whole excess — correction <= 0 or
 * cap-absorbed symmetric records price nothing, so that
 * price is byte-identical); reflexL's symmetric mouth
 * keeps 1.363 (cap only partly absorbs). Turn grid
 * [0,135deg]^2 resid 0.0000 at d < r (battery §0).
 * Negative mouth turns fly the miter-trim form instead
 * (west60 turnB=-30deg resid +0.085 at d 3.175, growing
 * as the neighbour crosses the bite) and price nothing
 * here — the bound stands, as it does for two bites
 * sharing a neighbour line / arc neighbours (no record)
 * and past d = r (the bounded term above; arcbitemouth's
 * exact form owns r <= d <= 2r at stack time and must
 * gate that bounded term to unrecorded bites there — on
 * this tree the two are disjoint by d). Far-end variants
 * (§4.5 census): a gouge-refused far round join (step
 * land < d from the far corner) flies the miter, longer
 * than the factor by (2tan(far/2)-far)d per far junction
 * (1.363 mm at far=pi/2, d 3.175) — the record carries
 * no far clearance, so that excess stands as a bounded
 * residual against this term; a filled-notch trim-path
 * switch leaves the mouth form exact (resid 0.002 after
 * the notch terms), so no gate is owed there.
 * Mouth-closed d<r (v426mouthclosedbite, margin scaling
 * v426mouthmarginscale): a canonical socket/keyhole mouth
 * (contour_arc_mouths [theta, r, w], theta < -pi) closes at
 * d = a = r*sin(phi/2), phi = -theta, when the mouth
 * vertices' join circles collide; past a the trim drops the
 * walls and flies a bridge (the two join arcs meeting over
 * the mouth, excess 2d*asin(a/d) - 2a over the chord) plus
 * an inner lobe (offset arc phi*(r-d) and two join arcs of
 * sweep beta, cos(beta) = (a^2 + h*sqrt(d^2-a^2))/(r*d),
 * h = -r*cos(phi/2)). Against the capped factor the
 * over-price is exactly S + 2w, S = phi*d - 2d*(asin(a/d) +
 * beta) — S(a) = 0, S(r-) = 2r(phi-pi) beside the hook term
 * at d >= r (sibling window, disjoint) — less a margin for
 * the trim's sampled-polygon deficit. The deficit is not
 * bounded by a fixed 0.02: the split path samples pieces at
 * 2 degrees, and the join circles' chord sagitta
 * d*(1-cos(1deg)) shifts the near-tangent bridge crossing
 * by ~sagitta*d/sqrt(d^2-a^2), so S - over grows like
 * d^2/sqrt(d^2-a^2) near the gate (phi240 r20 d17.342
 * deficit 0.188, phi200 r6 gate deficit 0.037 — a fixed
 * 0.02 margin under-prices flown there). The margin scales:
 * max(0.02, 0.001*d^2/sqrt(d^2-a^2)) bounds the deficit in
 * every cell of a 336-cell socket sweep (phi185-350, r2-40,
 * gate/mid/near-r; worst deficit/margin 0.597, worst under
 * -0.012) and a 72-cell keyhole sweep (worst ratio 0.575),
 * and stays 0.02 at the canonical keep-forms (socket270
 * d4/4.9, keyhole wall15 — pins byte-identical). The gate
 * d > a+0.02 skips the artefact band just past closure,
 * where the trim flies a duplicate lobe (over -11.9 at
 * a+0.01, socket270) and the factor already under-prices.
 * No [theta, r]-only term can price this: the same
 * [-4.712, 5] reads over 0 (keyhole wall15, d=3.175, mouth
 * open), 31.282 (kinked hook, d=3.175, neighbour-set
 * closure, no record), 7.785 (socket, d=4), 37.787
 * (keyhole wall15, d=4) — the record carries the wall the
 * arc entry cannot. A record must consume a matching
 * contour_arcs entry (theta/radius within 0.01) and pass
 * the hostile guards (finite, phi in (pi+0.01, 2pi-0.01),
 * r > 0, 0 <= 2w < perim) or it prices nothing; absent
 * record keeps the factor bound byte-identical. Emission
 * rides v426mouthclosedbite (DONE awaiting cohort merge);
 * this consumer + scaled margin is the composition point —
 * whichever lands second keeps the scaled margin line. */
function outerContourPerim(
  e: PlanInputLayer["est"],
  perim: number,
  contours: number,
  d: number,
): number {
  const steiner = perim + 2 * Math.PI * d * contours;
  if (e.contour_sharp === undefined || e.contour_round === undefined) {
    return steiner;
  }
  // Degenerate factors (v426sharpcensus): the cap + finite/>0
  // check below already catches exploded/non-finite factors,
  // but a huge negative factor at large perim keeps exact > 0
  // and under-prices (sharp -2000, perim 10000) — plausibility
  // is checked on the factors themselves, like shrink.
  if (
    !plausibleSharp(e.contour_sharp, contours) ||
    !plausibleRound(e.contour_round, contours)
  ) {
    return steiner;
  }
  if (
    !plausibleTupleList(e.contour_round_joins) ||
    !plausibleTupleList(e.contour_arcs) ||
    !plausibleTupleList(e.contour_kink_joins_out) ||
    !plausibleTupleList(e.contour_outer_notches) ||
    !plausibleTupleList(e.contour_outer_v_notches)
  ) {
    return steiner;
  }
  const joins = e.contour_round_joins;
  if (joins === undefined && e.contour_round > 0) return steiner;
  // Charged-term plausibility (v426kinkwindowguard,
  // kinkjoinbogus §4.2-4.3): the sibling terms below charge
  // unconditionally outward (the join dMax is the inward
  // guard and never gates here; the arc swing window is
  // inward-only), so a bogus theta/sweep/radius is a charged
  // bogus term — estFacing's guards, mirrored: a join theta
  // is 0 (rounded-to-zero) or a plausibleJoinTerm, the
  // aggregate b stays under the shared 1000/loop cap (a
  // consistent scalar round past it already prices Steiner
  // above), an arc entry is a plausibleArc. A malformed
  // whole field or entry (non-array, non-number charged
  // component) prices Steiner instead of throwing/coercing.
  if (
    (joins !== undefined && !Array.isArray(joins)) ||
    (e.contour_arcs !== undefined && !Array.isArray(e.contour_arcs)) ||
    (e.contour_kink_joins_out !== undefined &&
      !Array.isArray(e.contour_kink_joins_out))
  ) {
    return steiner;
  }
  let b = 0;
  // Round-join aggregate consistency (v426outwardroundjoinagg,
  // conjunctive with the kink guards above/below in this one
  // loop): scalar contour_round is exactly the joins' term
  // sum theta + 2*tan(theta/2) (3 dp rounding; merge sums
  // scalar + concatenates joins), so an aggregate
  // inconsistent with the scalar in either direction is a
  // bogus hand/stored record (10x[1.571,9999] under scalar
  // 17.854 priced 16.640 vs legit 22.991) and prices Steiner.
  // Tolerance: 0.001*(2+tan^2(theta/2)) per join (term
  // derivative) + 0.001/loop scalar/merged rounding.
  let joinTermSum = 0;
  let joinTol = 0.001 * Math.max(1, contours);
  let sharpJoinTol = 0;
  for (const join of joins ?? []) {
    if (!Array.isArray(join)) return steiner;
    const theta: unknown = join[0];
    if (typeof theta !== "number" || (theta !== 0 && !plausibleJoinTerm(theta))) {
      return steiner;
    }
    const tanTerm = 2 * Math.tan(theta / 2);
    b += tanTerm;
    joinTermSum += theta + tanTerm;
    joinTol += 0.001 * (2 + (tanTerm / 2) ** 2);
    sharpJoinTol += (1 + (tanTerm / 2) ** 2) * 0.0005;
  }
  if (b > DEGENERATE_CONTOUR_SHARP_CAP * Math.max(1, contours)) return steiner;
  if (Math.abs(joinTermSum - e.contour_round) > joinTol) return steiner;
  let arcSweep = 0;
  for (const arc of e.contour_arcs ?? []) {
    if (!Array.isArray(arc)) return steiner;
    const [theta, r]: unknown[] = arc;
    if (typeof theta !== "number" || typeof r !== "number" || !plausibleArc(theta, r)) {
      return steiner;
    }
    arcSweep += theta;
  }
  // Arc aggregate consistency (see plausibleArcAggregate,
  // conjunctive with the per-entry guards above): a net sweep
  // the sharp/round evidence cannot pay for prices Steiner,
  // like a degenerate factor. The scalar round is the
  // evidence here — plausibleRound already capped it.
  if (
    !plausibleArcAggregate(
      arcSweep,
      (e.contour_arcs ?? []).length,
      e.contour_sharp,
      e.contour_round,
      contours,
    )
  ) {
    return steiner;
  }
  // Outward kink joins (v426kinkfinish, see above): subtract
  // the sharp sum's kink excess per junction emitting at d.
  // Hand/stored records are not trusted as-is
  // (v426kinkjoinbogus + v426kinkwindowguard, conjunctive):
  // the classifier only emits delta in (0, pi) (rounding to
  // 0.000 at 3 dp for a hairline kink), dMin > 0 (stored
  // >= 0.001 after inward rounding; 0 is the hand form) and
  // dMax <= 9999 (the never-refuses sentinel). A charged
  // record is plausible only for delta 0 or a
  // plausibleJoinTerm delta inside a finite, in-range
  // window; the charged excess sum stays under the
  // 1000/loop cap; a malformed entry or non-number edges
  // that would charge by coercion are bogus. Implausible
  // prices Steiner per loop. Gated-off records (NaN/
  // inverted/excluding d) are not charged and keep the
  // miter price.
  let kinkExcess = 0;
  for (const rec of e.contour_kink_joins_out ?? []) {
    if (!Array.isArray(rec)) return steiner;
    const [delta, dMin, dMax]: unknown[] = rec;
    if (
      typeof dMin === "number" &&
      typeof dMax === "number" &&
      d >= dMin &&
      d <= dMax
    ) {
      if (
        typeof delta !== "number" ||
        !Number.isFinite(dMin) ||
        !Number.isFinite(dMax) ||
        dMin < 0 ||
        dMax > 9999 ||
        (delta !== 0 && !plausibleJoinTerm(delta))
      ) {
        return steiner;
      }
      kinkExcess += 2 * Math.tan(delta / 2) - delta;
    } else if (
      (typeof dMin !== "number" || typeof dMax !== "number") &&
      d >= (dMin as number) &&
      d <= (dMax as number)
    ) {
      // Non-number edges that would charge by coercion.
      return steiner;
    }
  }
  if (kinkExcess > 1000 * Math.max(1, contours)) return steiner;
  // V-notch sharp consistency (v426sharpconsistency,
  // vnotchbridgecap §4.1): a V record's apex contributes
  // -2*tan(phi) = -4h/w to contour_sharp (unequal
  // [w,h,minArm]: -2*tan((phi1+phi2)/2)), its mouths and
  // every other convex line-line junction contribute b, and
  // every remaining junction is concave (<= 0) except
  // convex arc kinks — so legit records satisfy
  //   apexSum <= b - contour_sharp + kinkAllowance + tol
  // with slack exactly 0 on a plain V outline (census:
  // spike+slit cancellation slack 3.99, b carrying the
  // spike; rect-notch/serrated/channel/poly slack >= 0;
  // semicircular bite+V slack -4, its two delta=pi/2 kink
  // terms). The kink allowance reads the kink records
  // (inward + outward, window or not — the bite window
  // [0.024, 2.5] excludes d 3.175 while its junctions still
  // sit in sharp) capped at 16/loop (four bite units): a
  // thin arc-leaf tip cancelling a slit reads slack
  // -1.9..-278 by leaf radius, so no uncapped separator
  // exists — legit cancellation past the cap prices
  // Steiner (bounded fallback, named), and a bogus gated
  // kink record inflates the allowance by at most the cap.
  // tol is the 3 dp rounding budget: joinTol above, sharp
  // 0.0005/loop, per-record w/h (and arm) derivatives.
  // Inconsistent records (tan400 [[0.1,20]] on sharp -8.38
  // priced 274.346 s, 100x[[4,20]] 208.192 s, legit 27.160)
  // price Steiner per loop, like the other charged-term
  // guards. Malformed/degenerate records price nothing and
  // are not counted (the sibling bridge-cap filter and the
  // unequal-arm guard own those forms at stack).
  {
    const vField: unknown = e.contour_outer_v_notches;
    if (Array.isArray(vField) && vField.length > 0) {
      let apexSum = 0;
      let vTol = 0;
      for (const entry of vField) {
        if (!Array.isArray(entry)) continue;
        const [w, h, minArm]: unknown[] = entry;
        if (
          typeof w !== "number" || typeof h !== "number" ||
          !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0
        ) {
          continue;
        }
        if (entry.length >= 3) {
          if (
            typeof minArm !== "number" || !Number.isFinite(minArm) ||
            minArm <= 0 || minArm >= w
          ) {
            continue;
          }
          const a1 = Math.max(minArm, 0.001);
          const a2 = Math.max(w - minArm, 0.001);
          const s = Math.atan2(h, a1) + Math.atan2(h, a2);
          const apex = 2 * Math.tan(s / 2);
          apexSum += apex;
          const dS =
            a1 / (a1 * a1 + h * h) + a2 / (a2 * a2 + h * h) +
            h / (a1 * a1 + h * h) + h / (a2 * a2 + h * h);
          vTol += (1 + (apex / 2) * (apex / 2)) * dS * 0.0005;
        } else {
          apexSum += (4 * h) / w;
          const wEff = Math.max(w, 0.001);
          vTol += 0.0005 * (4 / wEff + (4 * h) / (wEff * wEff));
        }
      }
      if (apexSum > 0) {
        let kinkTerm = 0;
        for (const field of [e.contour_kink_joins_out, e.contour_kink_joins]) {
          if (!Array.isArray(field)) continue;
          for (const rec of field) {
            if (!Array.isArray(rec)) continue;
            const delta: unknown = rec[0];
            if (
              typeof delta === "number" && Number.isFinite(delta) &&
              delta > 0 && delta < Math.PI
            ) {
              kinkTerm += 2 * Math.tan(delta / 2);
            }
          }
        }
        const allowance = Math.min(16 * Math.max(1, contours), kinkTerm);
        const tol = sharpJoinTol + vTol + 0.0005 * Math.max(1, contours);
        if (apexSum > b - e.contour_sharp + allowance + tol) return steiner;
      }
    }
  }
  // Shallow concave dip (v426shallowconcavegap): a flagged
  // arc ([theta, r, 1], theta in (-(pi-0.01), 0) — collinear
  // line neighbours, a dip in a straight edge) heals at
  // d >= r with the two mouth-corner arcs, so its mouth-kink
  // excess 4*tan(phi/4)-phi (phi = -theta, two junctions of
  // delta phi/2) leaves the factor before the cap and the
  // fillet vanish term below skips it in favour of the
  // mouth-arc bracket — where the unflagged vanish price
  // falls (2*tan(phi/2)-phi)*(d-r) under the cap (phi3.13
  // r10 d12.7: ~905 mm under, price negative). The kink-join
  // windows for the mouth junctions end before d = r, so
  // this never double-subtracts kinkExcess. A third element
  // other than exactly 1 is not the flag (stored/hand pairs
  // keep the vanish price byte-identical).
  let dipExcess = 0;
  for (const arc of e.contour_arcs ?? []) {
    const [theta, r, flag] = arc as [number, number, unknown];
    if (
      flag === 1 && theta < 0 && theta > -(Math.PI - 0.01) &&
      r > 0 && d >= r
    ) {
      dipExcess += 4 * Math.tan(-theta / 4) + theta;
    }
  }
  const uncappedFactor =
    e.contour_sharp + e.contour_round - 2 * b + arcSweep - kinkExcess - dipExcess;
  const factor = Math.min(uncappedFactor, 2 * Math.PI * contours);
  // Pre-kink factor (v426asymmouthjoin): cap adjustment vs
  // this raw form so kink-window excess never double-counts.
  const factorRaw = uncappedFactor + kinkExcess;
  let exact = perim + factor * d;
  // Elbow/chamber lobe-band records (v426elbowlobeband,
  // see the docstring): [mouth, chain, factorExc,
  // clearance, d0, lobe0, ...] price bridged + lobe in
  // the band d0 <= d < clearance only — at/above
  // clearance the bridged form is the channel record's
  // regime, below d0 the factor stands, so the two
  // records never double-correct. Hostile records
  // (non-array, non-finite, mouth outside (0, 50], chain
  // not exceeding the mouth or the perimeter, clearance
  // not past the band, knots unsorted / rising / out of
  // bounds) price nothing.
  // Lobe/channel clearance gap band (v426lobegapband,
  // elbowlobeband §4.1+§4.3): the channel record
  // (v426nonrecttrimrecord contour_outer_channels
  // [mouth, chain, factorExc, clearance]) gates the
  // bridged price at d >= its clearance (grid + step
  // margin, ceil3; hook6 3.609, bulb 7.176) while the
  // lobe record (v426elbowlobeband contour_outer_lobes
  // [mouth, chain, factorExc, clearance, knots...])
  // gates bridged+lobe at d < its clearance (grid +
  // refine, floor3; hook6 3.479, bulb 7.142). Between
  // the clearances the flown contour is bridged-exact
  // (census: hook6 bridged err <= 0.42 at the band's
  // left edge — the surviving lobe tail — 0.001
  // mid-band; bulb/spiral/dove <= 0.002 across) but
  // both sibling gates price the factor, over by
  // 42-144 mm contour. A matching pair (same
  // mouth/chain/factorExc to rounding, gap width
  // <= 0.5) prices the channel's bridged form inside
  // the band only — correction -(chain-mouth) + bridge
  // excess - deltaFactor*d read through the 2pi cap
  // cumulatively, clamped so it never prices above the
  // factor — so the sibling-gated cells on both sides
  // stay byte-identical and neither seam double-counts.
  // Channel-only / lobe-only / mismatched / hostile
  // records price nothing here (a lone channel below
  // its clearance may still hide a surviving lobe; a
  // lone lobe above its clearance has no bridged
  // proof). The pinch band w/2 < d < w/2 + 0.02 stays
  // factor: flown there is unbridged, spikes at
  // w/2 + 0.01 (spiral 502.712 vs factor 358.590), and
  // only reaches bridged+lobe by w/2 + 0.019.
  const gapChannels = (Array.isArray(e.contour_outer_channels)
    ? e.contour_outer_channels
    : []
  ).filter(
    (rec): rec is [number, number, number, number] =>
      Array.isArray(rec) &&
      rec.length === 4 &&
      rec.every((v) => typeof v === "number" && Number.isFinite(v)) &&
      rec[0] > 0 &&
      rec[0] <= 50 &&
      rec[1] > rec[0] &&
      rec[1] <= perim + 0.01 &&
      Math.abs(rec[2]) <= 100 &&
      rec[3] > rec[0] / 2 + 0.04 &&
      rec[3] <= 50,
  );
  const gapLobes = (Array.isArray(e.contour_outer_lobes)
    ? e.contour_outer_lobes
    : []
  ).filter((rec): rec is number[] => {
    if (!Array.isArray(rec) || rec.length < 8 || rec.length % 2 !== 0) return false;
    if (!rec.every((v) => typeof v === "number" && Number.isFinite(v))) return false;
    const [w, len, fexc, clear] = rec as [number, number, number, number];
    if (!(w > 0 && w <= 50)) return false;
    if (!(len > w && len <= perim + 0.01)) return false;
    if (Math.abs(fexc) > 100) return false;
    if (!(clear > w / 2 + 0.04 && clear <= 50)) return false;
    if (rec[4]! < w / 2 + 0.015 || rec[4]! >= clear) return false;
    for (let k = 4; k < rec.length; k += 2) {
      if (rec[k]! > clear) return false;
      if (k > 4 && rec[k]! <= rec[k - 2]!) return false;
      if (rec[k + 1]! < 0 || rec[k + 1]! > len + w) return false;
      if (k > 4 && rec[k + 1]! > rec[k - 1]! + 1e-9) return false;
    }
    return true;
  });
  const lobes = gapLobes;
  const gapCorr: number[] = [];
  {
    const usedLobes = new Set<number>();
    let factorAfter = uncappedFactor;
    const cap = 2 * Math.PI * contours;
    for (const [w, len, fexc, clrChan] of gapChannels) {
      const li = gapLobes.findIndex(
        (rec, i) =>
          !usedLobes.has(i) &&
          Math.abs(rec[0]! - w) <= 0.002 &&
          Math.abs(rec[1]! - len) <= 0.002 &&
          Math.abs(rec[2]! - fexc) <= 0.002 &&
          rec[3]! < clrChan &&
          clrChan - rec[3]! <= 0.5,
      );
      if (li < 0) continue;
      usedLobes.add(li);
      const clrLobe = gapLobes[li]![3]!;
      if (d < clrLobe || d >= clrChan) continue;
      const bridge = 2 * d * Math.asin(Math.min(1, w / (2 * d))) - w;
      const deltaFactor =
        Math.min(factorAfter, cap) - Math.min(factorAfter - fexc, cap);
      gapCorr.push(Math.max(0, len - w - bridge + deltaFactor * d));
      factorAfter -= fexc;
    }
  }
  for (const corr of gapCorr) exact -= corr;
  const lobeCorr: number[] = [];
  for (const rec of lobes) {
    const [w, len, fexc, clear] = rec as [number, number, number, number];
    if (d < rec[4]! || d >= clear) continue;
    let lobe = rec[rec.length - 1]!;
    for (let k = 4; k + 3 < rec.length; k += 2) {
      if (d >= rec[k]! && d <= rec[k + 2]!) {
        lobe =
          rec[k + 1]! +
          ((rec[k + 3]! - rec[k + 1]!) * (d - rec[k]!)) / (rec[k + 2]! - rec[k]!);
        break;
      }
    }
    const bridge = 2 * d * Math.asin(Math.min(1, w / (2 * d))) - w;
    // The cap already absorbed (factor - uncappedFactor)*d
    // of the excursion's factor terms; the first applied
    // record's correction reads through it so the priced
    // contour is bridged + lobe, not cap-shortened twice.
    const capAdj = lobeCorr.length === 0 ? (factor - uncappedFactor) * d : 0;
    lobeCorr.push(Math.max(0, len - w + fexc * d - bridge - lobe + capAdj));
  }
  // Gouge-refused far round joins (v426farjoinland, see
  // job.ts): per record whose clearance d exceeds, the
  // miter flies instead of the factor's round arc — add
  // the excess after the cap (a single refused junction on
  // a convex outline flies past 2*pi*d). Hand/stored
  // records are not trusted as-is: malformed, implausible
  // theta, negative/non-finite clearance, a theta matching
  // no contour_round_joins entry (multiset, 3dp tolerance —
  // a duplicate past the joins invents a junction), or a
  // charged excess sum over 1000/loop prices Steiner.
  // Absent/empty field is byte-identical (old records).
  const joinsOut = e.contour_round_joins_out;
  if (joinsOut !== undefined) {
    if (!Array.isArray(joinsOut)) return steiner;
    const joinThetas = (joins ?? []).map(([theta]) => theta);
    let farExcess = 0;
    for (const rec of joinsOut) {
      if (!Array.isArray(rec) || rec.length !== 2) return steiner;
      const [theta, dMaxOut] = rec as [number, number];
      if (
        typeof theta !== "number" ||
        typeof dMaxOut !== "number" ||
        !plausibleJoinTerm(theta) ||
        !Number.isFinite(dMaxOut) ||
        dMaxOut < 0
      ) {
        return steiner;
      }
      const match = joinThetas.findIndex(
        (t) => typeof t === "number" && Math.abs(t - theta) <= 0.002,
      );
      if (match < 0) return steiner;
      joinThetas.splice(match, 1);
      if (d > dMaxOut) farExcess += (2 * Math.tan(theta / 2) - theta) * d;
    }
    if (farExcess > 1000 * Math.max(1, contours)) return steiner;
    exact += farExcess;
  }
  // Rectangular-notch trim corrections (v426trimrecord, see
  // the docstring): applied after the cap — the cap bounds
  // the kink excess elsewhere on the outline, the notch
  // correction is its own decomposition. Degenerate records
  // (non-positive/non-finite width or depth) price nothing;
  // malformed field/entry forms price nothing likewise —
  // the absent-field factor, legit siblings standing —
  // never throw or charge by coercion
  // (v426kinkwindowinward). A null field is the absent form.
  const notchField = e.contour_outer_notches;
  const notchRecords = (Array.isArray(notchField) ? notchField : []).filter(
    (entry) =>
      Array.isArray(entry) &&
      Number.isFinite(entry[0]) &&
      Number.isFinite(entry[1]) &&
      entry[0]! > 0 &&
      entry[1]! > 0,
  );
  // Bbox consistency (v426notchplausiblecap,
  // kinkwindowinward §4.3): width and depth are outline
  // segment lengths with endpoints inside the bbox (the
  // merged bbox is the union), so a charged record past
  // the bbox diagonal (+0.01 rounding slack) is impossible
  // geometry — [[4,100]] in a 60x40 bbox priced the filled
  // bridge at face value (11.161 s vs Steiner 31.129); the
  // exact <= 0 fallback only caught [[4,1e9]]. The
  // diagonal, not the max side: a rotated legit notch
  // attains depth 100 in an 86.267x86.267 bbox (diag 122).
  // Only charged forms guard (filled d > w/2, or shallow
  // h < d): a gated-off record charges no correction and
  // keeps the factor price. Absent/null/implausible bbox
  // keeps today's price — no invented refutation. A
  // refuted record prices Steiner per loop, never below
  // the flown bound. Malformed records were filtered
  // above (v426kinkwindowinward) and price nothing.
  if (plausibleBbox(e.bbox_mm)) {
    const diag =
      Math.hypot(e.bbox_mm[2] - e.bbox_mm[0], e.bbox_mm[3] - e.bbox_mm[1]) +
      0.01;
    if (
      notchRecords.some(
        ([w, h]) => (w! > diag || h! > diag) && !(w! >= 2 * d && h! >= d),
      )
    ) {
      return steiner;
    }
  }
  // Notch aggregate bound (v426notchaggregatebound,
  // notchplausiblecap §4.2): each record is three disjoint
  // outline segs (depth+width+depth; merged records/perims
  // both sum), so sum(2h+w) cannot exceed the perimeter.
  // Past it (slack 0.01 + 0.002/record) a charged form
  // (filled d > w/2 or shallow h < d) prices Steiner per
  // loop; gated-off aggregates keep the factor price. No
  // bbox is read. Keep-both with the diagonal cap above.
  const notchSegSum = notchRecords.reduce(
    (s, [w, h]) => s + 2 * h! + w!,
    0,
  );
  if (
    notchSegSum > perim + 0.01 + 0.002 * notchRecords.length &&
    notchRecords.some(([w, h]) => d > w! / 2 || h! < d)
  ) {
    return steiner;
  }
  // Bottom-notch records (v426shallowbottomtrim): priced
  // per record by bottomNotchCorrection; a trimming
  // bottom notch switches the loop to the trimming
  // offsetter like a filled rectangular notch.
  const bottomModels = (e.contour_outer_bottom_notches ?? [])
    .map((rec) => bottomNotchCorrection(rec, d, perim))
    .filter((m) => m !== null);
  const anyBottomTrim = bottomModels.some((m) => m.trim);
  const tagOf = (r: readonly number[]): number | undefined =>
    r.length === 5 || r.length === 7 ? r[4] : r.length === 3 ? r[2] : undefined;
  // Narrow-channel fill (v426twonotchchannel,
  // twonotchinteract §4.1): a notch in a channel floor
  // (lands both sides, risers to convex mouths, record
  // riser depths) with channel width Wc = w+lands < 2d
  // fills whole — the offset bridges the channel mouth,
  // replacing the excursion (risers + lands + notch chain)
  // with the mouth segment plus mouth-corner arcs: the
  // general channel form -(len-Wc) + bridge(Wc) -
  // deltaFactor*d, factor read through the cap, in place
  // of the notch+land terms (rect fexc 2pi-8; V fexc
  // pi-4+2phi-2tan(phi)). Exact on the probe grid (rect+V
  // Dc >= 2, worst 0.003; shallow risers residual <= 1.3).
  // Unequal risers (mouth not level) and bogus/absent
  // riser depths price as before — no fill invented.
  type ChanFill = { wc: number; len: number; fexc: number };
  const chanFill = (
    w: number,
    chain: number,
    fexc: number,
    lp: unknown,
    ln: unknown,
    dp: unknown,
    dn: unknown,
  ): ChanFill | null => {
    if (
      typeof lp !== "number" || typeof ln !== "number" ||
      typeof dp !== "number" || typeof dn !== "number" ||
      !Number.isFinite(lp) || !Number.isFinite(ln) ||
      !Number.isFinite(dp) || !Number.isFinite(dn) ||
      lp < 0 || ln < 0 || dp <= 0 || dn <= 0 ||
      Math.abs(dp - dn) > 0.01 + 0.001 * dp
    ) {
      return null;
    }
    const wc = w + lp + ln;
    const len = dp + dn + lp + ln + chain;
    if (!(wc < 2 * d) || !(len > wc) || len > perim) return null;
    return { wc, len, fexc };
  };
  const rectFill = (r: readonly number[]): ChanFill | null =>
    r.length === 7
      ? chanFill(r[0]!, r[0]! + 2 * r[1]!, 2 * Math.PI - 8, r[2], r[3], r[5], r[6])
      : null;
  const vField = e.contour_outer_v_notches;
  const vRecords = (Array.isArray(vField) ? vField : []).filter(
    (entry) =>
      Array.isArray(entry) &&
      typeof entry[0] === "number" &&
      typeof entry[1] === "number" &&
      Number.isFinite(entry[0]) &&
      Number.isFinite(entry[1]) &&
      entry[0]! > 0 &&
      entry[1]! > 0,
  );
  const vFill = (r: readonly number[]): ChanFill | null => {
    if (r.length !== 6) return null;
    const a = r[0]! / 2;
    const phi = Math.atan2(r[1]!, a);
    return chanFill(
      r[0]!,
      2 * Math.hypot(a, r[1]!),
      Math.PI - 4 + 2 * phi - 2 * Math.tan(phi),
      r[2], r[3], r[4], r[5],
    );
  };
  const anyFilled =
    notchRecords.some((r) => d > r[0]! / 2 || rectFill(r) !== null) ||
    vRecords.some((r) => vFill(r) !== null);
  const tagged =
    contours > 1 &&
    notchRecords.length > 0 &&
    notchRecords.every((r) => {
      const tag = tagOf(r);
      return tag !== undefined && Number.isInteger(tag) && tag >= 0 && tag < contours;
    });
  const filledLoops = new Set(
    tagged
      ? notchRecords
          .filter((r) => d > r[0]! / 2 || rectFill(r) !== null)
          .map((r) => tagOf(r)!)
      : [],
  );
  // Excursion replacements share the factor-through-cap
  // accounting (rect/V channel fills + bridging channels).
  let factorAfter = uncappedFactor;
  const applyExcursion = ({ wc, len, fexc }: ChanFill): void => {
    const cap = 2 * Math.PI * contours;
    const bridge = 2 * d * Math.asin(Math.min(1, wc / (2 * d))) - wc;
    const deltaFactor =
      Math.min(factorAfter, cap) - Math.min(factorAfter - fexc, cap);
    exact += -(len - wc) + bridge - deltaFactor * d;
    factorAfter -= fexc;
  };
  const landE1 = (g: number): number => {
    const a = Math.acos(Math.min(1, Math.max(-1, (d - g) / d)));
    return d * a - (Math.PI / 2) * d - g + 2 * d - d * Math.sin(a);
  };
  // General outer-channel trim (v426nonrecttrimrecord,
  // see the docstring): a non-rectangular excursion
  // bridges its mouth once d > mouth/2 and d reaches the
  // void clearance — the flown contour then replaces the
  // excursion with the mouth segment plus the two
  // mouth-corner arcs, correcting the factor price by
  // -(length-mouth) - factor*d + bridge excess, with the
  // factor term read through the 2pi cap (the rest of
  // the outline keeps its capped factor). Keep-both at
  // stack (v426farshadowtrim): this bridged term already
  // prices the excursion's neighbour-line trim, so the
  // far-join excess must not also charge junctions inside
  // the excursion (see segments.ts channel scan). Below the
  // clearance a chamber/elbow lobe survives and the
  // factor price stands. Degenerate/hostile records
  // (non-positive or non-finite mouth/clearance, length
  // not exceeding the mouth or the perimeter, factor
  // past the plausibility bound) price nothing.
  const channelField = e.contour_outer_channels;
  const channels = (Array.isArray(channelField) ? channelField : []).filter(
    (entry): entry is [number, number, number, number] => {
      if (!Array.isArray(entry) || entry.length < 4) return false;
      const [w, len, fexc, clr] = entry as number[];
      return (
        typeof w === "number" && Number.isFinite(w) && w > 0 && w <= 10000 &&
        typeof len === "number" && Number.isFinite(len) && len > w && len <= perim &&
        typeof fexc === "number" && Number.isFinite(fexc) && Math.abs(fexc) <= 100 &&
        typeof clr === "number" && Number.isFinite(clr) && clr > 0 && clr <= 10000
      );
    },
  );
  const bridging = channels.filter(([w, , , clr]) => d > w / 2 && d >= clr);
  // Single trimPath boolean OR across filled notch,
  // bridging channel, and lobe-band bridge: the
  // shallow-notch delta subtracts once however many
  // records switch the loop (elbowlobeband flag).
  const trimPath =
    contours === 1 &&
    (anyFilled || anyBottomTrim || bridging.length > 0 || lobeCorr.length > 0 || gapCorr.length > 0);
  for (const corr of lobeCorr) exact -= corr;
  for (const rec of notchRecords) {
    const w = rec[0]!;
    const h = rec[1]!;
    const landPrev = rec.length >= 4 ? rec[2] : undefined;
    const landNext = rec.length >= 4 ? rec[3] : undefined;
    const loop = tagOf(rec);
    const fill = rectFill(rec);
    if (fill !== null) {
      applyExcursion(fill);
      continue;
    }
    const s = h < d ? Math.sqrt(Math.max(0, 2 * d * h - h * h)) : Infinity;
    if (d > w / 2) {
      const bridge =
        2 * d * Math.asin(Math.min(w / 2, s) / d) + Math.max(0, w - 2 * s) - w;
      exact -= 2 * h + (Math.PI - 4) * d - bridge;
    } else if (h < d) {
      exact += (4 - Math.PI) * d;
      if (trimPath || (tagged && filledLoops.has(loop!))) {
        const s = Math.sqrt(2 * d * h - h * h);
        exact -= 2 * h + 2 * s - 2 * d * Math.asin(s / d);
      }
    }
    for (const land of [landPrev, landNext]) {
      if (land === undefined || !(land >= 0) || !Number.isFinite(land) || land >= d) continue;
      if (d > w / 2) {
        const g = Math.max(land, d - w);
        let eFilled: number;
        if (g >= d - w / 2) {
          eFilled = landE1(g);
        } else {
          const a = Math.acos(Math.min(1, Math.max(-1, (d - g - w) / d)));
          eFilled =
            d * (a - Math.PI / 2) -
            2 * d * Math.asin(Math.min(1, w / (2 * d))) -
            (g - d) +
            d -
            d * Math.sin(a);
        }
        exact += h < d ? Math.min(eFilled, landE1(Math.max(land, d - s))) : eFilled;
      } else if (h > d) {
        exact += contours === 1 && !anyFilled && !anyBottomTrim ? (2 - Math.PI / 2) * d : landE1(land);
      } else if (h < d && trimPath) {
        exact += landE1(Math.max(land, d - s));
      }
    }
  }
  for (const [w, len, fexc] of bridging) {
    applyExcursion({ wc: w, len, fexc });
  }
  // Short mixed segments (v426shortsegmentrecord, see the
  // docstring): plain excess (2-pi/2)d at R < d - 0.05,
  // 2(d-R) in the band below d; the trimming path (a
  // filling notch, single loop) reads E1(R) throughout.
  const shortSegs = Array.isArray(e.contour_short_segments)
    ? e.contour_short_segments.filter(
        (r) => typeof r === "number" && r > 0 && Number.isFinite(r),
      )
    : [];
  for (const r of shortSegs) {
    if (r >= d) continue;
    if (trimPath) {
      const a = Math.acos(Math.min(1, Math.max(-1, (d - r) / d)));
      exact += d * a - (Math.PI / 2) * d - r + 2 * d - d * Math.sin(a);
    } else if (r < d - 0.05) {
      exact += (2 - Math.PI / 2) * d;
    } else {
      exact += 2 * (d - r);
    }
  }
  // Adjacent-short composition (v426stairtreadcompose, see
  // the docstring): each record prices its composed target
  // net of predecessor records already pricing its segments
  // — short-segment lengths are consumed from a pool, notch
  // land tuples matched once — so standalone and stacked
  // nets agree and nothing is double-charged. Degenerate
  // records (non-positive/non-finite/non-array, cap not
  // 0/1) price nothing.
  const plainForm = (x: number): number =>
    x >= d ? 0 : x < d - 0.05 ? (2 - Math.PI / 2) * d : 2 * (d - x);
  const e1Form = (x: number): number => {
    if (x >= d) return 0;
    const a = Math.acos(Math.min(1, Math.max(-1, (d - x) / d)));
    return d * a - (Math.PI / 2) * d - x + 2 * d - d * Math.sin(a);
  };
  const shortPool: number[] = Array.isArray(
    (e as { contour_short_segments?: unknown }).contour_short_segments,
  )
    ? ((e as { contour_short_segments: unknown[] }).contour_short_segments.filter(
        (r): r is number =>
          typeof r === "number" && r > 0 && Number.isFinite(r),
      ) as number[])
    : [];
  const consumeShort = (len: number, form: (x: number) => number): number => {
    const idx = shortPool.findIndex((r) => Math.abs(r - len) <= 0.011);
    if (idx < 0) return 0;
    const [hit] = shortPool.splice(idx, 1);
    return form(hit!);
  };
  const validRec = (r: unknown): r is [number, number, number, number] =>
    Array.isArray(r) &&
    r.length >= 4 &&
    r.slice(0, 4).every(
      (v) => typeof v === "number" && Number.isFinite(v),
    );
  const stairRecs = Array.isArray(e.contour_stair_treads)
    ? e.contour_stair_treads.filter(
        (r) =>
          Array.isArray(r) &&
          r.length >= 5 &&
          (r[0] === 0 || r[0] === 1) &&
          r.slice(1).every(
            (v) => typeof v === "number" && v > 0 && Number.isFinite(v),
          ),
      )
    : [];
  for (const [convexFirst, ...lens] of stairRecs) {
    const form = trimPath ? e1Form : plainForm;
    const forms = lens.map(form);
    let target = forms.reduce((s, v) => s + v, 0);
    // Convex-shared adjacencies fly one excess, not two;
    // the concave-shared cap lands once per run.
    let capDelta = 0;
    for (let i = 0; i + 1 < lens.length; i++) {
      const convexAdj = i % 2 === 0 === (convexFirst === 1);
      if (convexAdj) {
        target -= Math.min(forms[i]!, forms[i + 1]!);
      } else if (!trimPath && lens[i]! < d && lens[i + 1]! < d) {
        capDelta = Math.max(
          capDelta,
          forms[i + 1]! - 2 * (d - lens[i + 1]!),
        );
      }
    }
    target -= Math.max(0, capDelta);
    let already = 0;
    for (const len of lens) already += consumeShort(len, form);
    exact += target - already;
  }
  if (contours === 1 && !trimPath) {
    const landRecs = Array.isArray(e.contour_land_risers)
      ? e.contour_land_risers.filter(
          (r) => validRec(r) && r.every((v) => v > 0),
        )
      : [];
    // Notch land tuples already pricing a land (pairinteract
    // 4-tuples), each side consumed once.
    const rawNotches = Array.isArray(e.contour_outer_notches)
      ? (e.contour_outer_notches as unknown as number[][])
      : [];
    const usedLand = new Set<string>();
    for (const [g, riser, w, h] of landRecs) {
      if (!(w >= 2 * d && h > d)) continue;
      const target =
        g < d && riser < d
          ? Math.min(
              plainForm(g) + plainForm(riser),
              (2 - Math.PI / 2) * d + 2 * (d - Math.max(g, riser)),
            )
          : plainForm(g) + plainForm(riser);
      let already = consumeShort(riser, plainForm);
      for (let ti = 0; ti < rawNotches.length; ti++) {
        const tuple = rawNotches[ti]!;
        if (!Array.isArray(tuple) || tuple.length < 4) continue;
        if (Math.abs(tuple[0]! - w) > 0.011 || Math.abs(tuple[1]! - h) > 0.011) {
          continue;
        }
        const side = [2, 3].find(
          (s) =>
            !usedLand.has(`${ti}:${s}`) &&
            typeof tuple[s] === "number" &&
            Math.abs(tuple[s]! - g) <= 0.011,
        );
        if (side !== undefined) {
          usedLand.add(`${ti}:${side}`);
          already += plainForm(g);
          break;
        }
      }
      exact += target - already;
    }
  }
  // Bottom-notch corrections (v426shallowbottomtrim, see
  // the docstring): after the cap like the notch
  // corrections. On a single-loop layer a trim trigger
  // (filled rectangular notch or trimming bottom notch)
  // switches every bottom notch to its envelope form;
  // merged layers keep the per-record form.
  for (const m of bottomModels) {
    exact += trimPath ? m.envelope : m.corr;
  }
  // Concave-arc vanish (see above): past d = r the arc drops
  // and the neighbours miter-trim. A flagged shallow dip
  // ([theta, r, 1]) heals instead — no vanish term; the
  // healed contour sits under the factor price by the
  // mouth-arc bracket r*phi - 2*d*asin(r*sin(phi/2)/d)
  // (the two mouth arcs sweep 2*asin(w/2d), not phi, once
  // d > r; exact on the probed grid, phi2.5 r2 d3.175:
  // 0.931 under the cap), on top of the dipExcess factor
  // correction above.
  for (const arc of e.contour_arcs ?? []) {
    const [theta, r, flag] = arc as [number, number, unknown];
    if (flag === 1 && theta < 0 && theta > -(Math.PI - 0.01)) {
      if (r > 0 && d >= r) {
        const phi = -theta;
        exact -= r * phi - 2 * d * Math.asin(Math.min(1, (r * Math.sin(phi / 2)) / d));
      }
      continue;
    }
    if (theta < 0 && theta > -Math.PI && d > r) {
      exact -= (theta - 2 * Math.tan(theta / 2)) * (d - r);
    }
  }
  // Symmetric V-notch trim corrections (v426trimvnotch,
  // see the docstring): regime by the mouth-arc gouge
  // guard mirrored from offsetLoopRaw (5-degree sampling,
  // threshold d - 0.05, against the opposite slope — the
  // incident edges sit exactly d from every arc point),
  // then the apex miter's join tolerance and inversion.
  // Degenerate records price nothing; malformed field /
  // entry forms price nothing likewise — the absent-field
  // factor, legit siblings standing — never throw or
  // charge by coercion (v426vnotchbridgecap).
  // Charged-term plausibility (v426vnotchbridgecap,
  // facingvnotchcopy §4.1): the bridge term's 2d*tan(phi)
  // is unbounded for a hostile extreme-aspect record
  // ([[0.001,1e9]] priced estProfile 1.2698e12 s), but a
  // legit record is consistent with the est it rides on —
  // its slopes are outline segments (sum 2L <= perim) and
  // its apex contributes -2*tan(phi) to contour_sharp,
  // capped at 1000/loop by plausibleSharp (emission past
  // the cap drops the record, sharpsourcecap) — so the
  // charged corrections' total magnitude is bounded by
  // perim + 1000*d*loops. Past that the record set is
  // inconsistent and prices Steiner per loop, mirroring
  // kinkjoinbogus's aggregate charged-term cap. Only
  // charged regimes count; guard-passing records price
  // no correction and stand. A narrow-channel V fill
  // (v426twonotchchannel) prices as the excursion
  // replacement instead, never both.
  let vCorrection = 0;
  let vChargedAbs = 0;
  for (const rec of vRecords) {
    const w = rec[0]!;
    const h = rec[1]!;
    const fill = vFill(rec);
    if (fill !== null) {
      applyExcursion(fill);
      continue;
    }
    if (rec.length === 3) {
      // Unequal V (v426unequalvtrim, nonrecttrimrecord
      // §4.3): [w, h, minArm], apex foot splitting the
      // mouth a1/a2. Reconstruct the local raw offset in
      // mouth coordinates A(0,0) B(a1,-h) C(w,0): each
      // mouth arc is guard-sampled against the opposite
      // slope (refused -> mouth miter), the apex miter P
      // joins the offset slopes, and the correction is
      // the local flown path minus the factor's local
      // share. Past the apex join tolerance (signed arm
      // length -s > 2d+5, the generator's onSeg window)
      // the split path bridges the mouth; a shallow
      // one-sided refusal with crossed mouth miters
      // bridges too. Measured on a 1260-cell
      // w x h x split x d grid: 1258 cells within
      // 0.05 mm, worst 0.21 (arc-regime arm inversion at
      // the transition). Hostile arm values (outside the
      // mouth, non-finite, implausibly large) price
      // nothing.
      const a1 = rec[2];
      if (!(a1 > 0) || !(a1 < w) || !Number.isFinite(a1) || w > 10000 || h > 10000) continue;
      const a2 = w - a1;
      const L1 = Math.hypot(a1, h);
      const L2 = Math.hypot(a2, h);
      const phi1 = Math.atan2(h, a1);
      const phi2 = Math.atan2(h, a2);
      const S = phi1 + phi2;
      const t1 = Math.tan(phi1 / 2);
      const t2 = Math.tan(phi2 / 2);
      const distSeg = (
        px: number, py: number,
        ax: number, ay: number, bx: number, by: number,
      ): number => {
        const vx = bx - ax;
        const vy = by - ay;
        let t = ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy);
        t = Math.max(0, Math.min(1, t));
        return Math.hypot(px - ax - t * vx, py - ay - t * vy);
      };
      const guard = (
        cx: number, ang0: number, ang1: number,
        ax: number, ay: number, bx: number, by: number,
      ): boolean => {
        const steps = Math.max(1, Math.ceil(Math.abs(ang1 - ang0) / (Math.PI / 36)));
        for (let k = 0; k <= steps; k++) {
          const ang = ang0 + ((ang1 - ang0) * k) / steps;
          if (distSeg(cx + d * Math.cos(ang), d * Math.sin(ang), ax, ay, bx, by) < d - 0.05) {
            return true;
          }
        }
        return false;
      };
      const refuseA = guard(0, Math.PI / 2 - phi1, Math.PI / 2, a1, -h, w, 0);
      const refuseC = guard(w, Math.PI / 2, Math.PI / 2 + phi2, 0, 0, a1, -h);
      // Apex miter: intersection of the offset slopes
      // h*x + a1*y = d*L1 and h*x - a2*y = h*w - d*L2.
      const yP = (d * (L1 + L2) - h * w) / w;
      const xP = (d * L1 - a1 * yP) / h;
      const n1x = h / L1;
      const n1y = a1 / L1;
      const n2x = -h / L2;
      const n2y = a2 / L2;
      // Signed arm lengths mouth-tangent -> P (arm 1) and
      // P -> mouth-tangent (arm 2); negative past inversion.
      const s1 = (xP - d * n1x) * (a1 / L1) + (yP - d * n1y) * (-h / L1);
      const s2 = (w + d * n2x - xP) * (a2 / L2) + (d * n2y - yP) * (h / L2);
      const bridge =
        -(L1 + L2) +
        d * (2 * Math.asin(Math.min(1, w / (2 * d))) - S + 2 * Math.tan(S / 2)) +
        Math.max(0, w - 2 * d);
      if (
        Math.max(-s1, -s2) > 2 * d + 5 ||
        (refuseA !== refuseC && yP > d && d * (t1 + t2) > w)
      ) {
        vCorrection += bridge;
        vChargedAbs += Math.abs(bridge);
        if (vChargedAbs > perim + DEGENERATE_CONTOUR_SHARP_CAP * d * Math.max(1, contours)) return steiner;
        continue;
      }
      let local = 0;
      let xStart: number;
      let xEnd: number;
      if (refuseC) {
        xStart = w - d * t2;
        local += Math.hypot(xP - xStart, yP - d);
      } else {
        xStart = w;
        local += phi2 * d + Math.hypot(xP - (w + d * n2x), yP - d * n2y);
      }
      if (refuseA) {
        xEnd = d * t1;
        local += Math.hypot(xP - xEnd, yP - d);
      } else {
        xEnd = 0;
        local += Math.hypot(xP - d * n1x, yP - d * n1y) + phi1 * d;
      }
      const unequalCorr =
        -(xStart - xEnd) + local + w - (L1 + L2) - (S - 2 * Math.tan(S / 2)) * d;
      vCorrection += unequalCorr;
      vChargedAbs += Math.abs(unequalCorr);
      if (vChargedAbs > perim + DEGENERATE_CONTOUR_SHARP_CAP * d * Math.max(1, contours)) return steiner;
      continue;
    }
    const a = w / 2;
    const L = Math.hypot(a, h);
    const phi = Math.atan2(h, a);
    const tan = h / a;
    const bridge = -2 * L + 2 * d * (Math.asin(Math.min(1, a / d)) - phi + tan);
    const steps = Math.max(1, Math.ceil(phi / (Math.PI / 36)));
    let refuses = false;
    for (let k = 0; k <= steps; k++) {
      const alpha = (phi * k) / steps;
      const px = a - d * Math.sin(alpha);
      const py = h + d * Math.cos(alpha);
      // Distance to the opposite slope (0,0)-(-a,h).
      let t = (-a * px + h * py) / (a * a + h * h);
      t = Math.max(0, Math.min(1, t));
      if (Math.hypot(px + a * t, py - h * t) < d - 0.05) {
        refuses = true;
        break;
      }
    }
    // Regime correction (above) + land interaction
    // (v426twonotchinteract): a mouth land g < d to a
    // concave step corner. Pair gaps and convex lands are
    // additive-exact (land -1). Per land, by regime:
    // bridged (C/Cvanish): the bridge arc trims at the
    // riser offset — landE1(g) once the arc meeting point
    // clears the riser line (g >= d-a), the far-arc form
    // inside it, and ~0 when the whole mouth sits within
    // d of the riser (g+w < d, flown == model measured).
    // Miter/spike (B1/B2): plain while every raw endpoint
    // clears the riser by d-0.05 (the min-distance guard),
    // excess only the tread reversal
    // 2*max(0, d-g-d*tan(phi/2)); past it the raw loop is
    // rejected and the bridge flies instead
    // (bridge - regime + bridge-land). Guard-passing (A):
    // g >= d-0.05 the arc clears the riser, exact; below
    // it the arc gouges and the plain path flies the
    // mouth miter +(2*tan(phi/2)-phi)*d plus tread
    // reversal, until the min-distance guard rejects the
    // raw loop and the split path trims the mouth arc at
    // the riser offset (landE1) or, when the arc never
    // reaches it (g < d*(1-sin(phi))), the slope offset
    // line at the riser offset (slope form below). Both
    // lands price additively (channel measured) except a
    // channel narrower than 2d (w+lands < 2d), which fills
    // whole and keeps the additive price (residual).
    // Legacy 2-tuples / bogus lands price as before.
    let regime: "A" | "B1" | "B2" | "C" = "A";
    let corr = 0;
    if (refuses) {
      if (d * tan - L > 2 * d + 5) { regime = "C"; corr = bridge; }
      else if (d <= L / (tan - Math.tan(phi / 2))) {
        regime = "B1";
        corr = 2 * (2 * Math.tan(phi / 2) - phi) * d;
      } else { regime = "B2"; corr = -4 * L + (4 * tan - 2 * phi) * d; }
    } else if (d >= (L * a) / h) {
      regime = "C";
      corr = bridge;
    }
    let corrTotal = corr;
    const lands = rec.length >= 4 ? [rec[2], rec[3]] : [];
    const validLands = lands.filter(
      (g): g is number => g !== undefined && g >= 0 && Number.isFinite(g),
    );
    const narrowChannel =
      validLands.length === 2 && w + validLands[0]! + validLands[1]! < 2 * d;
    if (!narrowChannel) {
      const dt = d * Math.tan(phi / 2);
      const bridgeLand = (g: number): number => {
        if (g + w < d) return 0;
        if (g >= d - a) return landE1(g);
        const th = Math.acos(Math.min(1, Math.max(-1, (d - g - w) / d)));
        return d * (th - Math.PI / 2 + 2 - Math.sin(th) - 2 * Math.asin(Math.min(1, a / d))) - g;
      };
      for (const g of validLands) {
        if (g >= d) continue;
        if (regime === "C") {
          corrTotal += bridgeLand(g);
        } else if (regime === "B1" || regime === "B2") {
          const split =
            Math.min(g + w - dt, g + dt, regime === "B2" ? g + a : Infinity) < d - 0.05;
          corrTotal += split
            ? (g + w < d ? 0 : bridge - corr) + bridgeLand(g)
            : 2 * Math.max(0, d - g - dt);
        } else if (g < d - 0.05) {
          const split = Math.min(g + dt, g + w - d * Math.sin(phi)) < d - 0.05;
          if (!split) {
            corrTotal += (2 * Math.tan(phi / 2) - phi) * d + 2 * Math.max(0, d - g - dt);
          } else if (g >= d * (1 - Math.sin(phi))) {
            corrTotal += landE1(g);
          } else {
            corrTotal +=
              (g - d + d * Math.sin(phi)) / Math.cos(phi) -
              phi * d - g + 2 * d + (d - g) * tan - d / Math.cos(phi);
          }
        }
      }
    }
    vCorrection += corrTotal;
    vChargedAbs += Math.abs(corrTotal);
    if (
      vChargedAbs >
      perim + DEGENERATE_CONTOUR_SHARP_CAP * d * Math.max(1, contours)
    ) {
      return steiner;
    }
  }
  let capAdjustmentCounted = false;
  // Composition (v426arcbitemouth §5): the exact bite form
  // below supersedes concavearcbite's bounded term for a
  // recorded bite it actually prices (plausible record,
  // radius-multiset match to a contour_arcs bite, r <= d
  // <= 2r) — gate the bounded term to unrecorded bites or
  // recorded bites subtract twice. Hostile/unmatched
  // records and d > 2r keep the bounded term (the bound
  // stands there).
  const exactBiteRadii: number[] = [];
  {
    const arcBiteRadii = (e.contour_arcs ?? [])
      .filter(([theta, r]) => theta <= -Math.PI + 0.01 && theta >= -Math.PI - 0.01 && r > 0)
      .map(([, r]) => r);
    const biteRecords = Array.isArray(e.contour_arc_bites)
      ? e.contour_arc_bites
      : [];
    for (const rec of biteRecords) {
      if (!Array.isArray(rec)) continue;
      const [r, turnA, turnB, L1, L2, farPrev, farNext] = rec;
      if (
        ![r, turnA, turnB, L1, L2, farPrev, farNext].every(Number.isFinite) ||
        r <= 0 || L1 <= 0 || L2 <= 0 ||
        [turnA, turnB, farPrev, farNext].some((t) => Math.abs(t) > Math.PI - 0.05) ||
        d < r || d > 2 * r
      ) {
        continue;
      }
      const match = arcBiteRadii.findIndex((br) => Math.abs(br - r) <= 0.01);
      if (match < 0) continue;
      arcBiteRadii.splice(match, 1);
      exactBiteRadii.push(r);
    }
  }
  // Bite chains (v426twobiteshared, see above): per
  // recorded cluster at rMax <= d <= 2*rMax, subtract the
  // local factor contribution minus the flown local chain,
  // replicated from offsetLoopRaw's joins between the kept
  // offset elements (bites drop at d >= r; a concave arc
  // element prices only while d <= R, before its vanish
  // term above fires). The cap adjustment is counted once,
  // however many chains apply. Records must consume
  // matching contour_arcs entries (bite radii, arc
  // theta/radius, within rounding) — an unmatched or
  // hostile record prices nothing.
  const arcPool = (Array.isArray(e.contour_arcs) ? e.contour_arcs : [])
    .filter((a) => Array.isArray(a))
    .map(([theta, r]) => ({ theta, r, used: false, recorded: false }));
  let chainCorrection = 0;
  let chainApplied = 0;
  for (const rec of Array.isArray(e.contour_arc_bite_chains)
    ? e.contour_arc_bite_chains
    : []) {
    if (!Array.isArray(rec) || rec.length < 13 || (rec.length - 1) % 4 !== 0) continue;
    const nEl = (rec.length - 1) / 4;
    if (nEl > 15 || !rec.every((v) => typeof v === "number" && Number.isFinite(v))) continue;
    const farPrev = rec[0]!;
    if (Math.abs(farPrev) > Math.PI - 0.05) continue;
    interface ChainEl { kind: number; size: number; theta: number; turn: number }
    const els: ChainEl[] = [];
    let valid = true;
    for (let i = 0; i < nEl; i++) {
      const kind = rec[1 + 4 * i]!;
      const size = rec[2 + 4 * i]!;
      const theta = rec[3 + 4 * i]!;
      const turn = rec[4 + 4 * i]!;
      if ((kind !== 0 && kind !== 1) || !(size > 0) || size > 10000 ||
          Math.abs(turn) > Math.PI - 0.05) valid = false;
      if (kind === 0 && Math.abs(theta) > 0.001) valid = false;
      if (kind === 1 && (Math.abs(theta) <= 0.01 || theta < -Math.PI - 0.01 ||
          theta > Math.PI + 0.01)) valid = false;
      els.push({ kind, size, theta, turn });
    }
    if (!valid || els[0]!.kind !== 0 || els[nEl - 1]!.kind !== 0) continue;
    const isBiteEl = (el: ChainEl): boolean =>
      el.kind === 1 && el.theta <= -Math.PI + 0.01 && el.theta >= -Math.PI - 0.01;
    const bites = els.filter(isBiteEl);
    const arcEls = els.filter((el) => el.kind === 1 && !isBiteEl(el));
    // A single line-neighbour bite is the single-bite
    // record's form (v426arcbitemouth) — never price it
    // here, or a composed tree subtracts it twice.
    if (bites.length === 0 || bites.length > 6) continue;
    if (bites.length === 1 && arcEls.length === 0) continue;
    const rMax = Math.max(...bites.map((el) => el.size));
    // Tangent arc junctions only (a kinked arc junction's
    // kinkJoinsOut excess is already in the factor), and no
    // bite with arc neighbours on both sides (arc-arc join
    // candidate flips — residual, no record emitted).
    for (let i = 0; i < nEl; i++) {
      const el = els[i]!;
      if (el.kind === 1 && !isBiteEl(el)) {
        if (i === 0 || Math.abs(els[i - 1]!.turn) > 0.021 || Math.abs(el.turn) > 0.021) {
          valid = false;
        }
      }
      if (isBiteEl(el) && i > 0 && i + 1 < nEl &&
          els[i - 1]!.kind === 1 && els[i + 1]!.kind === 1) valid = false;
    }
    if (!valid) continue;
    // Match contour_arcs entries before pricing anything.
    const matched: number[] = [];
    for (const el of els) {
      if (el.kind !== 1) continue;
      const idx = arcPool.findIndex((a, ai) =>
        !a.used && !matched.includes(ai) &&
        Math.abs(a.r - el.size) <= 0.01 &&
        (isBiteEl(el)
          ? a.theta <= -Math.PI + 0.01 && a.theta >= -Math.PI - 0.01
          : Math.abs(a.theta - el.theta) <= 0.01));
      if (idx < 0) { valid = false; break; }
      matched.push(idx);
    }
    if (!valid) continue;
    // Valid matched record: its bites are recorded for the
    // bounded-bite gate below even outside the pricing
    // window (inert pins stand at the factor).
    for (const idx of matched) arcPool[idx]!.recorded = true;
    if (d < rMax || d > 2 * rMax) continue;
    if (arcEls.some((el) => el.theta < 0 && d > el.size)) continue;
    // Reconstruct the chain in a canonical frame (start at
    // the origin, first element heading +x) and offset each
    // element outward by d; dropped bites leave the kept
    // neighbours to join across the mouth.
    interface Pt { x: number; y: number }
    interface Orig extends ChainEl { entry: Pt; exit: Pt; entryDir: number; centre: Pt | null }
    const orig: Orig[] = [];
    let pos: Pt = { x: 0, y: 0 };
    let dir = 0;
    for (const el of els) {
      const entry = { ...pos };
      const entryDir = dir;
      let exit: Pt;
      let centre: Pt | null = null;
      if (el.kind === 0) {
        exit = { x: pos.x + el.size * Math.cos(dir), y: pos.y + el.size * Math.sin(dir) };
      } else {
        const sgn = Math.sign(el.theta);
        centre = {
          x: pos.x + sgn * el.size * -Math.sin(dir),
          y: pos.y + sgn * el.size * Math.cos(dir),
        };
        const rel = { x: pos.x - centre.x, y: pos.y - centre.y };
        exit = {
          x: centre.x + rel.x * Math.cos(el.theta) - rel.y * Math.sin(el.theta),
          y: centre.y + rel.x * Math.sin(el.theta) + rel.y * Math.cos(el.theta),
        };
        dir += el.theta;
      }
      orig.push({ ...el, entry, exit, entryDir, centre });
      pos = exit;
      dir += el.turn;
    }
    interface Off {
      idx: number; kind: number;
      p1?: Pt; p2?: Pt; c?: Pt; r?: number; a0?: number; a1?: number; ccw?: boolean;
    }
    const kept: Off[] = [];
    orig.forEach((o, idx) => {
      if (o.kind === 0) {
        const u = { x: Math.cos(o.entryDir), y: Math.sin(o.entryDir) };
        const nrm = { x: u.y, y: -u.x };
        kept.push({
          idx, kind: 0,
          p1: { x: o.entry.x + d * nrm.x, y: o.entry.y + d * nrm.y },
          p2: { x: o.exit.x + d * nrm.x, y: o.exit.y + d * nrm.y },
        });
      } else {
        const rOff = o.size + Math.sign(o.theta) * d;
        if (rOff <= 1e-9) return; // dropped bite / vanished arc
        const a0 = Math.atan2(o.entry.y - o.centre!.y, o.entry.x - o.centre!.x);
        kept.push({ idx, kind: 1, c: o.centre!, r: rOff, a0, a1: a0 + o.theta, ccw: o.theta > 0 });
      }
    });
    if (!kept.length) continue;
    const farNext = els[nEl - 1]!.turn;
    const sPrev = farPrev < 0 ? d * Math.tan(farPrev / 2) : 0;
    const sNext = farNext < 0 ? d * Math.tan(farNext / 2) : 0;
    const first = kept[0]!;
    const lastK = kept[kept.length - 1]!;
    if (first.kind === 0) {
      const o = orig[first.idx]!;
      first.p1 = {
        x: first.p1!.x + sPrev * Math.cos(o.entryDir),
        y: first.p1!.y + sPrev * Math.sin(o.entryDir),
      };
    }
    if (lastK.kind === 0) {
      const o = orig[lastK.idx]!;
      lastK.p2 = {
        x: lastK.p2!.x + sNext * Math.cos(o.entryDir),
        y: lastK.p2!.y + sNext * Math.sin(o.entryDir),
      };
    }
    const startOf = (o: Off): Pt => o.kind === 0
      ? o.p1!
      : { x: o.c!.x + o.r! * Math.cos(o.a0!), y: o.c!.y + o.r! * Math.sin(o.a0!) };
    const endOf = (o: Off): Pt => o.kind === 0
      ? o.p2!
      : { x: o.c!.x + o.r! * Math.cos(o.a1!), y: o.c!.y + o.r! * Math.sin(o.a1!) };
    const onSeg = (p: Pt, o: Off, tol: number): boolean => {
      if (o.kind === 0) {
        const vx = o.p2!.x - o.p1!.x;
        const vy = o.p2!.y - o.p1!.y;
        const len = Math.hypot(vx, vy);
        if (!len) return Math.hypot(p.x - o.p1!.x, p.y - o.p1!.y) <= tol;
        const t = ((p.x - o.p1!.x) * vx + (p.y - o.p1!.y) * vy) / len;
        const perp = Math.abs((p.x - o.p1!.x) * vy - (p.y - o.p1!.y) * vx) / len;
        return perp <= tol && t >= -tol && t <= len + tol;
      }
      const norm = (a: number): number => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const ang = Math.atan2(p.y - o.c!.y, p.x - o.c!.x);
      const span = o.ccw ? norm(o.a1! - o.a0!) || 2 * Math.PI : norm(o.a0! - o.a1!) || 2 * Math.PI;
      const rel = o.ccw ? norm(ang - o.a0!) : norm(o.a0! - ang);
      const arcTol = tol / Math.max(1e-9, o.r!);
      return rel <= span + arcTol || rel >= 2 * Math.PI - arcTol;
    };
    const candidates = (a: Off, b: Off): Pt[] => {
      const out: Pt[] = [];
      const lineCircle = (l: Off, c: Off): void => {
        const vx = l.p2!.x - l.p1!.x;
        const vy = l.p2!.y - l.p1!.y;
        const l2 = vx * vx + vy * vy;
        if (!l2) return;
        const t = ((c.c!.x - l.p1!.x) * vx + (c.c!.y - l.p1!.y) * vy) / l2;
        const px = l.p1!.x + t * vx;
        const py = l.p1!.y + t * vy;
        const h2 = c.r! * c.r! - ((c.c!.x - px) ** 2 + (c.c!.y - py) ** 2);
        if (h2 < 0) return;
        const h = Math.sqrt(h2) / Math.sqrt(l2);
        out.push({ x: px + h * vx, y: py + h * vy }, { x: px - h * vx, y: py - h * vy });
      };
      if (a.kind === 0 && b.kind === 0) {
        const u = { x: a.p2!.x - a.p1!.x, y: a.p2!.y - a.p1!.y };
        const v = { x: b.p2!.x - b.p1!.x, y: b.p2!.y - b.p1!.y };
        const den = u.x * v.y - u.y * v.x;
        // Near-parallel neighbours are the flat/slanted form:
        // rounded (3 dp) turns make exactly-parallel lines
        // read den ~1e-3 of scale with a spurious intersection
        // inside the join tolerance (arcbitemouth lesson).
        if (Math.abs(den) > 0.002 * Math.hypot(u.x, u.y) * Math.hypot(v.x, v.y)) {
          const sPar = ((b.p1!.x - a.p1!.x) * v.y - (b.p1!.y - a.p1!.y) * v.x) / den;
          out.push({ x: a.p1!.x + sPar * u.x, y: a.p1!.y + sPar * u.y });
        }
      } else if (a.kind === 0) lineCircle(a, b);
      else if (b.kind === 0) lineCircle(b, a);
      else {
        const dd = Math.hypot(b.c!.x - a.c!.x, b.c!.y - a.c!.y);
        if (dd >= 1e-9 && dd <= a.r! + b.r! && dd >= Math.abs(a.r! - b.r!)) {
          const t = (a.r! * a.r! - b.r! * b.r! + dd * dd) / (2 * dd);
          const h = Math.sqrt(Math.max(0, a.r! * a.r! - t * t));
          const mx = a.c!.x + ((b.c!.x - a.c!.x) * t) / dd;
          const my = a.c!.y + ((b.c!.y - a.c!.y) * t) / dd;
          const rx = (-(b.c!.y - a.c!.y) * h) / dd;
          const ry = ((b.c!.x - a.c!.x) * h) / dd;
          out.push({ x: mx + rx, y: my + ry }, { x: mx - rx, y: my - ry });
        }
      }
      return out;
    };
    // Simulate offsetLoopRaw's joins between consecutive
    // kept elements, in moves-length semantics (a line
    // counts the diagonal from the previous end, an arc
    // counts its sweep; the gap before an arc is not flown).
    interface OutSeg { kind: number; p2?: Pt; c?: Pt; r?: number; a0?: number; a1?: number; ccw?: boolean }
    const out: OutSeg[] = [];
    const pushOff = (o: Off): void => {
      out.push(o.kind === 0
        ? { kind: 0, p2: { ...o.p2! } }
        : { kind: 1, c: o.c, r: o.r, a0: o.a0, a1: o.a1, ccw: o.ccw });
    };
    pushOff(kept[0]!);
    for (let i = 1; i < kept.length; i++) {
      const prev = kept[i - 1]!;
      const cur = kept[i]!;
      const vertex = orig[prev.idx]!.exit;
      const tol = 2 * d + 5;
      const cands = candidates(prev, cur)
        .filter((p) => onSeg(p, prev, tol) && onSeg(p, cur, tol))
        .sort((x, y) =>
          Math.hypot(x.x - vertex.x, x.y - vertex.y) -
          Math.hypot(y.x - vertex.x, y.y - vertex.y));
      let join: Pt | undefined = cands[0];
      const miter = join;
      // Adjacent convex junction: the generator flies a
      // round join (plain arc / detour) when the miter
      // stands off the vertex by more than d + 0.01. Tangent
      // arc junctions and dropped-bite mouths never reach
      // this branch on an emitted record.
      if (join && cur.idx === prev.idx + 1 && orig[prev.idx]!.turn > 0 &&
          Math.hypot(join.x - vertex.x, join.y - vertex.y) > d + 0.01) {
        join = undefined;
      }
      const trimLast = (p: Pt): void => {
        const l = out[out.length - 1]!;
        if (l.kind === 0) l.p2 = { ...p };
        else {
          let a = Math.atan2(p.y - l.c!.y, p.x - l.c!.x);
          while (a - l.a1! > Math.PI) a -= 2 * Math.PI;
          while (a - l.a1! < -Math.PI) a += 2 * Math.PI;
          l.a1 = a;
        }
      };
      if (join) {
        trimLast(join);
        if (cur.kind === 0) out.push({ kind: 0, p2: { ...cur.p2! } });
        else {
          let a = Math.atan2(join.y - cur.c!.y, join.x - cur.c!.x);
          while (a - cur.a0! > Math.PI) a -= 2 * Math.PI;
          while (a - cur.a0! < -Math.PI) a += 2 * Math.PI;
          out.push({ kind: 1, c: cur.c, r: cur.r, a0: a, a1: cur.a1, ccw: cur.ccw });
        }
      } else if (miter && onSeg(miter, prev, 0.01) && onSeg(miter, cur, 0.01)) {
        const pe = endOf(prev);
        const cs = startOf(cur);
        trimLast(miter);
        if (Math.hypot(pe.x - miter.x, pe.y - miter.y) > 1e-6) out.push({ kind: 0, p2: pe });
        if (Math.hypot(cs.x - pe.x, cs.y - pe.y) > 1e-6) {
          out.push({
            kind: 1, c: vertex, r: d,
            a0: Math.atan2(pe.y - vertex.y, pe.x - vertex.x),
            a1: Math.atan2(cs.y - vertex.y, cs.x - vertex.x),
            ccw: true,
          });
        }
        if (Math.hypot(miter.x - cs.x, miter.y - cs.y) > 1e-6) out.push({ kind: 0, p2: miter });
        pushOff(cur);
      } else {
        const pe = endOf(prev);
        const cs = startOf(cur);
        if (Math.hypot(cs.x - pe.x, cs.y - pe.y) > 1e-6) {
          out.push({
            kind: 1, c: vertex, r: d,
            a0: Math.atan2(pe.y - vertex.y, pe.x - vertex.x),
            a1: Math.atan2(cs.y - vertex.y, cs.x - vertex.x),
            ccw: true,
          });
        }
        pushOff(cur);
      }
    }
    let flownLocal = 0;
    let curPt = startOf(kept[0]!);
    for (const o of out) {
      if (o.kind === 0) {
        flownLocal += Math.hypot(o.p2!.x - curPt.x, o.p2!.y - curPt.y);
        curPt = o.p2!;
      } else {
        const norm = (a: number): number => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
        const span = o.ccw
          ? norm(o.a1! - o.a0!) || 2 * Math.PI
          : norm(o.a0! - o.a1!) || 2 * Math.PI;
        flownLocal += o.r! * span;
        curPt = { x: o.c!.x + o.r! * Math.cos(o.a1!), y: o.c!.y + o.r! * Math.sin(o.a1!) };
      }
    }
    let localFactor = 0;
    els.forEach((el, i) => {
      localFactor += el.kind === 0 ? el.size : Math.abs(el.theta) * el.size;
      if (el.kind === 1) localFactor += el.theta * d;
      if (i < nEl - 1) localFactor += 2 * Math.tan(el.turn / 2) * d;
    });
    const correction = localFactor - flownLocal + sNext - sPrev;
    // Hostile bound: a legit correction is bite-scale, not
    // outline-scale — an invented record that would
    // subtract more than the bites' own arc length plus
    // join slack prices nothing.
    const bound = bites.reduce((s, el) => s + Math.PI * el.size + 2 * d, 0) +
      arcEls.length * 2 * d;
    if (!Number.isFinite(correction) || Math.abs(correction) > bound) continue;
    for (const idx of matched) arcPool[idx]!.used = true;
    chainCorrection += correction;
    chainApplied++;
  }
  if (chainApplied > 0) {
    exact -= chainCorrection;
    if (!capAdjustmentCounted) {
      exact -= (factor - uncappedFactor) * d;
      capAdjustmentCounted = true;
    }
  }
  // Cap adjustment counted once across chain / arc-both /
  // hook exact-form mechanisms (stack composition).
  capAdjustmentCounted = capAdjustmentCounted || chainApplied > 0;
  // Arc-both bite records (v426arcneighbourbite, see the
  // docstring): subtract the arc-arc trim correction per
  // record. Composition (stack §4.1): shares the chain
  // arcPool — a valid matched record marks its bite
  // recorded for the bounded-bite gate below even outside
  // the pricing window / phi gate (inert/bound pins stand
  // at the factor), matched arcs are consumed so no bite
  // prices twice across mechanisms, and the cap adjustment
  // counts once across chain + arc-both (already counted
  // above when a chain applied). Hostile shapes price
  // nothing and never throw.
  {
    let bothCorrection = 0;
    let bothApplied = 0;
    for (const rec of Array.isArray(e.contour_arc_bite_both)
      ? e.contour_arc_bite_both
      : []) {
      if (
        !Array.isArray(rec) ||
        rec.length !== 5 ||
        !rec.every((v) => typeof v === "number" && Number.isFinite(v))
      ) {
        continue;
      }
      const [r, thPrev, rPrev, thNext, rNext] = rec as [
        number, number, number, number, number,
      ];
      if (!(r > 0) || r > 10000) continue;
      if (!(rPrev > 0) || rPrev > 10000) continue;
      if (!(rNext > 0) || rNext > 10000) continue;
      if (!(thPrev > 0.01 && thPrev <= Math.PI + 0.01)) continue;
      if (!(thNext > 0.01 && thNext <= Math.PI + 0.01)) continue;
      const wants = [
        { theta: -Math.PI, r, bite: true },
        { theta: thPrev, r: rPrev, bite: false },
        { theta: thNext, r: rNext, bite: false },
      ];
      const matched: number[] = [];
      let valid = true;
      for (const w of wants) {
        const idx = arcPool.findIndex(
          (x, xi) =>
            !x.used &&
            !matched.includes(xi) &&
            Math.abs(x.r - w.r) <= 0.01 &&
            (w.bite
              ? x.theta <= -Math.PI + 0.01 && x.theta >= -Math.PI - 0.01
              : Math.abs(x.theta - w.theta) <= 0.01),
        );
        if (idx < 0) {
          valid = false;
          break;
        }
        matched.push(idx);
      }
      if (!valid) continue;
      for (const idx of matched) arcPool[idx]!.recorded = true;
      if (d < r || d > 2 * r) continue;
      const dist = rPrev + 2 * r + rNext;
      const aOff = rPrev + d;
      const bOff = rNext + d;
      const t = (aOff * aOff - bOff * bOff + dist * dist) / (2 * dist);
      if (!(t >= -aOff && t <= aOff)) continue;
      if (!(dist - t >= -bOff && dist - t <= bOff)) continue;
      const phiPrev = Math.acos(Math.max(-1, Math.min(1, t / aOff)));
      const phiNext = Math.acos(
        Math.max(-1, Math.min(1, (dist - t) / bOff)),
      );
      // Trim point off either arc span: the boundary line
      // trims instead — the bound stands at this d.
      if (phiPrev > thPrev + 0.002 || phiNext > thNext + 0.002) continue;
      const local =
        thPrev * rPrev + Math.PI * r + thNext * rNext +
        d * (thPrev - Math.PI + thNext);
      const flown = aOff * (thPrev - phiPrev) + bOff * (thNext - phiNext);
      const term = local - flown;
      if (!(term >= -0.01) || term > local + 1) continue;
      for (const idx of matched) arcPool[idx]!.used = true;
      bothCorrection += term;
      bothApplied++;
    }
    if (bothApplied) {
      const total =
        bothCorrection +
        (chainApplied > 0 ? 0 : (factor - uncappedFactor) * d);
      if (total > 0) {
        exact -= total;
        capAdjustmentCounted = true;
      }
    }
  }
  exact += vCorrection;
  // Semicircular-bite vanish (v426concavearcbite, see above):
  // past d = r the bite arc drops and the moves fly the gap
  // chord; subtract the bounded moves term per theta = -pi arc
  // WITHOUT a valid matched record (single-bite exact form
  // or bite chain) — a recorded bite is priced by its exact
  // decomposition (or stands at the factor outside its
  // window), never both.
  for (const a of arcPool) {
    const theta = a.theta;
    const r = a.r;
    if (!a.recorded && theta <= -Math.PI && theta >= -Math.PI - 0.01 && r > 0 && d >= r) {
      const recorded = exactBiteRadii.findIndex(
        (br) => Math.abs(br - r) <= 0.01,
      );
      if (recorded >= 0) {
        exactBiteRadii.splice(recorded, 1);
        continue;
      }
      exact -=
        (Math.PI - 2) * r - d * Math.atan2(2 * r, d) + (2 * r * d) / Math.hypot(2 * r, d);
    }
  }
  // Hook neighbour wall, exact form (v426hookneighbourwall,
  // see above): per recorded hook at r <= d <= 6.35,
  // subtract the local-loop correction. The cap adjustment
  // is counted once across chain / arc-both / hook
  // mechanisms. Records consume a matching contour_arcs
  // hook entry (phi/r within rounding) — an unmatched or
  // hostile record prices nothing, and a consumed arc is
  // gated out of the bounded socket term below (stack
  // composition: a recorded hook never subtracts twice;
  // an unrecorded or bound-rejected hook keeps the socket
  // bound).
  const hookConsumed = new Set<number>();
  if (d <= 6.35 && Array.isArray(e.contour_arc_hooks) && e.contour_arc_hooks.length > 0) {
    const hookArcs = (e.contour_arcs ?? [])
      .map(([theta, r], idx) => ({ phi: -theta, r, idx }))
      .filter((h) => h.phi > Math.PI + 0.01 && h.phi <= 2 * Math.PI && h.r > 0);
    // Sanity bound on the NET delta, not the raw local
    // correction: corr carries the local factor's excess
    // over the cap (2*tan(turn/2) at a near-pi mouth turn
    // inflates it past any length bound — socket350 corr
    // 455.5 at d = 5), and the cap adjustment below removes
    // exactly that excess once. Bounding corr alone priced
    // socket350 nothing (resid +29.668 stood); the net
    // corr - (uncappedFactor - factor)*d is the length
    // actually subtracted, bounded by the neighbour/arc
    // lengths it can remove. The aggregate check keeps a
    // multi-record layer from spending the once-counted
    // cap adjustment per record.
    const capExcess = (uncappedFactor - factor) * d;
    let hookCorrection = 0;
    let hookBound = 0;
    let hookApplied = 0;
    for (const rec of e.contour_arc_hooks) {
      if (!Array.isArray(rec) || rec.length !== 8) continue;
      const [phi, r, turnA, turnB, L1, L2, farPrev, farNext] = rec;
      if (
        ![phi, r, turnA, turnB, L1, L2, farPrev, farNext].every(
          (v) => typeof v === "number" && Number.isFinite(v),
        ) ||
        phi! <= Math.PI + 0.01 || phi! > 2 * Math.PI ||
        r! <= 0 || r! > 1000 || L1! <= 0 || L2! <= 0 || L1! > 10000 || L2! > 10000 ||
        [turnA, turnB, farPrev, farNext].some((t) => Math.abs(t!) > Math.PI - 0.05) ||
        d < r!
      ) {
        continue;
      }
      const match = hookArcs.findIndex(
        (h) => Math.abs(h.phi - phi!) <= 0.01 && Math.abs(h.r - r!) <= 0.01,
      );
      if (match < 0) continue;
      const corr = hookLocalCorrection(rec, d);
      const bound = L1! + L2! + phi! * r! + 10 * d + 10;
      if (corr === null || !(corr > 0) || corr - capExcess > bound) continue;
      hookConsumed.add(hookArcs[match]!.idx);
      hookArcs.splice(match, 1);
      hookCorrection += corr;
      hookBound += bound;
      hookApplied++;
    }
    if (hookApplied > 0 && hookCorrection - capExcess <= hookBound) {
      exact -= hookCorrection - (capAdjustmentCounted ? 0 : capExcess);
    } else {
      // Aggregate bound rejected: exact form prices nothing,
      // so the bounded socket term stands for these arcs.
      hookConsumed.clear();
    }
  }
  // Hook concave arc (see above): bounded zero-wall socket
  // term at d >= r, past the bite window, for hooks the
  // exact neighbour record did not consume.
  (e.contour_arcs ?? []).forEach(([theta, r], idx) => {
    if (
      !hookConsumed.has(idx) &&
      theta < -Math.PI - 0.01 &&
      theta >= -2 * Math.PI &&
      r > 0 &&
      Number.isFinite(r) &&
      d >= r
    ) {
      const phi = -theta;
      const chord = 2 * r * Math.sin(phi / 2);
      exact -=
        phi * r -
        chord -
        d * Math.atan2(chord, d) +
        (chord * d) / Math.hypot(chord, d);
    }
  });
  // Semicircular-bite exact form (v426arcbitemouth, see
  // above): per recorded bite at r <= d <= 2r, subtract the
  // local factor contribution minus the flown local chain.
  // The cap adjustment is counted once, however many
  // records apply. Records consume a matching contour_arcs
  // bite entry (radius within rounding) — an unmatched or
  // hostile record prices nothing.
  const biteRadii = (e.contour_arcs ?? [])
    .filter(([theta, r]) => theta <= -Math.PI + 0.01 && theta >= -Math.PI - 0.01 && r > 0)
    .map(([, r]) => r);
  let biteCorrection = 0;
  let biteApplied = 0;
  // Hostile stored/hand shape (verifier §5): a non-array list
  // or record prices nothing, like hostile values below.
  for (const rec of Array.isArray(e.contour_arc_bites) ? e.contour_arc_bites : []) {
    if (!Array.isArray(rec)) continue;
    const [r, turnA, turnB, L1, L2, farPrev, farNext] = rec;
    if (
      ![r, turnA, turnB, L1, L2, farPrev, farNext].every(Number.isFinite) ||
      r <= 0 || L1 <= 0 || L2 <= 0 ||
      [turnA, turnB, farPrev, farNext].some((t) => Math.abs(t) > Math.PI - 0.05) ||
      d < r || d > 2 * r
    ) {
      continue;
    }
    const match = biteRadii.findIndex((br) => Math.abs(br - r) <= 0.01);
    if (match < 0) continue;
    biteRadii.splice(match, 1);
    // Local frame: entry mouth A at the origin, exit mouth
    // B at (2r, 0), arc bulging +y, outward -y. Neighbour
    // directions from the mouth turns (arc entry tangent
    // +y, exit tangent -y); outward normals right of travel.
    const u1 = { x: Math.sin(turnA), y: Math.cos(turnA) };
    const u2 = { x: Math.sin(turnB), y: -Math.cos(turnB) };
    const n1 = { x: u1.y, y: -u1.x };
    const n2 = { x: u2.y, y: -u2.x };
    const sPrev = farPrev < 0 ? d * Math.tan(farPrev / 2) : 0;
    const sNext = farNext < 0 ? d * Math.tan(farNext / 2) : 0;
    const pStart = { x: -L1 * u1.x + d * n1.x + sPrev * u1.x, y: -L1 * u1.y + d * n1.y + sPrev * u1.y };
    const pe = { x: d * n1.x, y: d * n1.y };
    const cs = { x: 2 * r + d * n2.x, y: d * n2.y };
    const qEnd = { x: 2 * r + L2 * u2.x + d * n2.x + sNext * u2.x, y: L2 * u2.y + d * n2.y + sNext * u2.y };
    const onSegTol = (
      p: { x: number; y: number },
      a: { x: number; y: number },
      bb: { x: number; y: number },
      tol: number,
    ): boolean => {
      const vx = bb.x - a.x;
      const vy = bb.y - a.y;
      const len = Math.hypot(vx, vy);
      if (!len) return Math.hypot(p.x - a.x, p.y - a.y) <= tol;
      const t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len;
      const perp = Math.abs((p.x - a.x) * vy - (p.y - a.y) * vx) / len;
      return perp <= tol && t >= -tol && t <= len + tol;
    };
    let flownLocal: number | null = null;
    const den = u1.x * u2.y - u1.y * u2.x;
    // Near-parallel neighbours are the flat/slanted form:
    // rounded (3 dp) turns make exactly-parallel neighbours
    // read den ~4e-4 with a spurious intersection inside
    // the join tolerance, which would price the miter form
    // the generator never flies there.
    if (Math.abs(den) > 0.002) {
      const sPar = ((cs.x - pe.x) * u2.y - (cs.y - pe.y) * u2.x) / den;
      const x = { x: pe.x + sPar * u1.x, y: pe.y + sPar * u1.y };
      const tol = 2 * d + 5;
      if (onSegTol(x, pStart, pe, tol) && onSegTol(x, cs, qEnd, tol)) {
        flownLocal =
          Math.hypot(x.x - pStart.x, x.y - pStart.y) +
          Math.hypot(qEnd.x - x.x, qEnd.y - x.y);
      }
    }
    if (flownLocal === null) {
      if (Math.hypot(cs.x - pe.x, cs.y - pe.y) <= 1e-6) {
        flownLocal = L1 - sPrev + L2 + sNext;
      } else {
        let sweep = (Math.atan2(cs.y, cs.x) - Math.atan2(pe.y, pe.x)) % (2 * Math.PI);
        if (sweep < 0) sweep += 2 * Math.PI;
        if (sweep === 0) sweep = 2 * Math.PI;
        const csLen = Math.hypot(cs.x, cs.y);
        const arcEnd = { x: (d * cs.x) / csLen, y: (d * cs.y) / csLen };
        flownLocal =
          L1 - sPrev + d * sweep + Math.hypot(qEnd.x - arcEnd.x, qEnd.y - arcEnd.y);
      }
    }
    const localFactor =
      L1 + L2 + Math.PI * r +
      (2 * Math.tan(turnA / 2) + 2 * Math.tan(turnB / 2) - Math.PI) * d;
    biteCorrection += localFactor - flownLocal + sNext - sPrev;
    biteApplied++;
  }
  if (biteApplied > 0) {
    exact -= biteCorrection;
    if (!capAdjustmentCounted) {
      exact -= (factor - uncappedFactor) * d;
      capAdjustmentCounted = true;
    }
  }
  // Mouth-closed d<r (v426mouthclosedbite, see the docstring):
  // subtract S + 2w - 0.02 per canonical mouth record in the
  // window a+0.02 < d < r. Hostile shapes price nothing.
  const mouthArcs: unknown[] = Array.isArray(e.contour_arcs) ? [...e.contour_arcs] : [];
  for (const rec of Array.isArray(e.contour_arc_mouths) ? e.contour_arc_mouths : []) {
    if (!Array.isArray(rec)) continue;
    const [theta, r, w] = rec as [number, number, number];
    const phi = -theta;
    if (
      !Number.isFinite(theta) ||
      !Number.isFinite(r) ||
      !Number.isFinite(w) ||
      phi <= Math.PI + 0.01 ||
      phi >= 2 * Math.PI - 0.01 ||
      !(r > 0) ||
      !(w >= 0) ||
      2 * w >= perim
    ) {
      continue;
    }
    const a = r * Math.sin(phi / 2);
    if (!(d > a + 0.02 && d < r)) continue;
    const idx = mouthArcs.findIndex(
      (entry) =>
        Array.isArray(entry) &&
        Math.abs((entry as [number, number])[0] - theta) <= 0.01 &&
        Math.abs((entry as [number, number])[1] - r) <= 0.01,
    );
    if (idx < 0) continue;
    mouthArcs.splice(idx, 1);
    const h = -r * Math.cos(phi / 2);
    const s = Math.sqrt(d * d - a * a);
    const beta = Math.acos(Math.min(1, Math.max(-1, (a * a + h * s) / (r * d))));
    const bridge = phi * d - 2 * d * (Math.asin(a / d) + beta);
    const margin = Math.max(0.02, (0.001 * d * d) / s);
    exact -= Math.max(0, bridge + 2 * w - margin);
  }
  // Pre-vanish bite mouth (v426asymmouthjoin, see above):
  // join-arc form at d < r from the neighbour record. A
  // record prices only when it consumes a matching
  // contour_arcs bite entry (radius within 0.01, multiset —
  // a duplicate record finds no second arc) and passes the
  // hostile guards (finite, r/L > 0, turns in
  // [0, pi-0.05], far turns within +-(pi-0.05)); anything
  // else prices nothing and the factor/bound stands.
  const biteArcs = (e.contour_arcs ?? [])
    .filter(([theta, r]) => theta <= -Math.PI && theta >= -Math.PI - 0.01 && r > 0)
    .map(([, r]) => r);
  let mouthExcess = 0;
  let mouthRecords = 0;
  let allSymmetric = true;
  for (const rec of Array.isArray(e.contour_arc_bites) ? e.contour_arc_bites : []) {
    if (!Array.isArray(rec)) continue;
    const [r, turnA, turnB, l1, l2, farPrev, farNext] = rec;
    if (
      ![r, turnA, turnB, l1, l2, farPrev, farNext].every((v) => Number.isFinite(v)) ||
      !(r! > 0) || !(l1! > 0) || !(l2! > 0) ||
      turnA! < 0 || turnB! < 0 ||
      turnA! > Math.PI - 0.05 || turnB! > Math.PI - 0.05 ||
      Math.abs(farPrev!) > Math.PI - 0.05 || Math.abs(farNext!) > Math.PI - 0.05 ||
      !(d < r!)
    ) {
      continue;
    }
    const match = biteArcs.findIndex((ar) => Math.abs(ar - r!) <= 0.01);
    if (match < 0) continue;
    biteArcs.splice(match, 1);
    mouthExcess +=
      2 * Math.tan(turnA! / 2) - turnA! + (2 * Math.tan(turnB! / 2) - turnB!);
    mouthRecords++;
    if (
      Math.abs(turnA! - Math.PI / 2) > 0.01 ||
      Math.abs(turnB! - Math.PI / 2) > 0.01
    ) {
      allSymmetric = false;
    }
  }
  if (mouthRecords > 0) {
    // Cap adjustment counted once across bite mechanisms
    // (stack composition): if an earlier exact/hook/chain
    // term already counted (factor - uncappedFactor) * d,
    // only the mouth excess minus kink excess remains.
    const correction = capAdjustmentCounted
      ? (mouthExcess - kinkExcess) * d
      : mouthExcess * d + (factor - factorRaw) * d;
    // Cap-absorbed symmetric mouths price nothing (the cap
    // price is already flown-exact; rounded fields would
    // otherwise move it ~0.01 mm): FuncRaw at/above the cap
    // plus the whole mouth excess, within rounding.
    const absorbed =
      allSymmetric &&
      factorRaw >= 2 * Math.PI * contours + mouthExcess - 0.02;
    if (correction > 0 && !absorbed) {
      exact -= correction;
      capAdjustmentCounted = true;
    }
  }
  return Number.isFinite(exact) && exact > 0 ? exact : steiner;
}

/** Flown contour perimeters for a lobe-split through-cut
 * (v426tabbedlobesplit + v426tabbedlobeentry,
 * tabbedbottom §4.3/§4.1 — one helper, two caller gates):
 * when est.loop_outlines carries a complete positional
 * record (one entry per wire, at least one pinched wire's
 * outline), offset each recorded wire at wallOff with
 * offsetLoopAll — the generator's own lobes — and take
 * each unrecorded (null) wire's single contour from its
 * loop_rings record (perim - shrink*wallOff, the helical
 * per-loop form). A wire whose offset vanishes flies no
 * contour and contributes none (survivingWires counts the
 * wires that fly at least one contour; perWireCounts[i]
 * is wire i's contribution — a null wire contributes its
 * linear contour only when contour_i > 0, so perims alone
 * neither proves a null survivor flies nor a null
 * vanishing wire does not). Tab distribution
 * reads perims whenever the record is complete
 * (single-lobe/vanished-wire cases included), except
 * under a proven partial vanish whose per-wire counts
 * contradict the flown list (estProfile); the entry
 * terms read them only when a split is proven
 * (perims.length > contours and every wire surviving — a
 * vanished wire is offsetfailedwire's form, a single
 * surviving lobe prices as today) or, under that vanish,
 * when perWireCounts prove perims is the flown list.
 * Null when the record
 * is absent, incomplete, all-null, or bogus (incl.
 * implausible coordinates), when a null wire has no
 * complete loop_rings to price its contour from, or when
 * wallOff <= 0 (the generator never centres; an overcut
 * past the radius is not a flown form this prices). */
function lobeContourPerims(
  e: PlanInputLayer["est"],
  contours: number,
  wallOff: number,
): {
  perims: number[];
  survivingWires: number;
  outlineVanished: boolean[];
  perWireCounts: number[];
} | null {
  const outlines = e.loop_outlines;
  if (!Array.isArray(outlines) || outlines.length !== contours) return null;
  if (!(wallOff > 0) || !Number.isFinite(wallOff)) return null;
  if (!outlines.some((o) => o !== null)) return null;
  const rings = e.loop_rings;
  const perims: number[] = [];
  const outlineVanished: boolean[] = [];
  const perWireCounts: number[] = [];
  let survivingWires = 0;
  for (let i = 0; i < contours; i++) {
    const rec = outlines[i]!;
    if (rec === null) {
      const ring = Array.isArray(rings) && rings.length === contours ? rings[i] : undefined;
      if (
        ring === undefined || ring === null || typeof ring !== "object" ||
        !(ring.perim_mm > 0) ||
        !Number.isFinite(ring.perim_mm) ||
        !Number.isFinite(ring.shrink)
      ) {
        return null;
      }
      const c = ring.perim_mm - shrinkFactor(ring.shrink) * wallOff;
      if (c > 0 && Number.isFinite(c)) {
        perims.push(c);
        survivingWires += 1;
        perWireCounts.push(1);
      } else {
        perWireCounts.push(0);
      }
      // A null wire's linear c <= 0 is not an outlines proof
      // (serrated contour_i < 0 can still fly a lobe);
      // v426profilevanishloops proves null wires by perim.
      outlineVanished.push(false);
      continue;
    }
    if (!Array.isArray(rec)) return null;
    // Hostile coordinates never reach the offsetter.
    for (const r of rec) {
      if (!Array.isArray(r)) return null;
      for (let k = 1; k < r.length; k++) {
        const v = r[k];
        if (typeof v !== "number" || !Number.isFinite(v) || Math.abs(v) > DESCRIPTOR_COORD_CAP_MM) return null;
      }
    }
    const segs = outlineLoopSegs(rec);
    if (segs === null) return null;
    const lobes = offsetLoopAll({ layer: "", segs, closed: true }, -wallOff);
    if (lobes.length > 0) survivingWires += 1;
    perWireCounts.push(lobes.length);
    outlineVanished.push(lobes.length === 0);
    for (const lobe of lobes) {
      let per = 0;
      for (const sg of lobe) {
        per +=
          sg.kind === "line"
            ? Math.hypot(sg.p2.x - sg.p1.x, sg.p2.y - sg.p1.y)
            : sg.r * (Math.abs(sg.a1 - sg.a0) || 2 * Math.PI);
      }
      if (!plausibleRecordPerim(per)) return null;
      perims.push(per);
    }
  }
  return { perims, survivingWires, outlineVanished, perWireCounts };
}
/** The placed-0 diagonal extra, one decision
 * (v426tabbedfirstseg + v426grainfirstseg, tabbedplaced0
 * §4.1): a single contour placing no tab flies its first
 * bottom segment diagonal from tabHeight to zBot, extra
 * hypot(seg, tabThick) - seg at feed. Flipped from the
 * climb default (conventional layer default, or
 * grain-aligned long axis == sheet grain,
 * decideLoopCutDirection) the reversed record
 * (first_seg_rev_mm) prices exact; not flipped, the climb
 * record (first_seg_mm) does. The other record is never
 * priced for the wrong direction (climb seg under-prices
 * a flipped loop, through 40x8 by 0.0088 s). With a
 * plausible record [a, b, dMax] and offset distance d in
 * its verified window, seg = a + b*d; absent / hostile /
 * out-of-window the bound tabThick/feed stands — extra <
 * tabThick for every seg > 0, so the bound never
 * under-prices. Guards mirror classifier emission
 * (a >= 0, |b| <= 7 — a circle's 2*pi is the legit
 * extreme, dMax <= 25) plus seg <= contourPerim: invented
 * geometry is not a discount. */
function placed0DiagonalS(
  e: LayerEstimate,
  st: ToolplanSettings,
  d: number,
  contourPerim: number,
  tabThick: number,
  feed: number,
): number {
  const flipped =
    st.cut_direction === "conventional" ||
    (st.grain_direction != null && e.loop_long_axis === st.grain_direction);
  const rec = flipped ? e.first_seg_rev_mm : e.first_seg_mm;
  if (
    Array.isArray(rec) && rec.length === 3 &&
    rec.every((v) => typeof v === "number" && Number.isFinite(v))
  ) {
    const [a, b, dMax] = rec as [number, number, number];
    const seg = a + b * d;
    if (
      a >= 0 && a <= 10000 && Math.abs(b) <= 7 &&
      dMax > 0 && dMax <= 25 && d > 0 && d <= dMax &&
      seg > 0 && seg <= contourPerim + 0.01
    ) {
      return (Math.hypot(seg, tabThick) - seg) / feed;
    }
  }
  return tabThick / feed;
}

/** Flown contour starts for a lobe-split through-cut
 * (v426lobestartrecord, tabbedlobeentry §4.4): the extra
 * lobe's approach was the nominal APPROACH_MM because lobe
 * starts are not in the record — but they are derivable
 * from it. When est.loop_outlines carries a complete
 * positional record (one entry per wire, at least one
 * pinched wire's outline), offset each recorded wire at
 * wallOff with offsetLoopAll — the generator's own lobes,
 * in flown order (a grain reversal does not move a closed
 * contour's start) — and take each unrecorded (null)
 * wire's single contour start from its loops record
 * (start_mm - wallOff*offset_mm, the E3 contour-start
 * form; the design start alone is not exact and a null
 * wire without the pair falls back whole-layer). A static
 * lobe-start field could not carry this: starts move with
 * wallOff (BIG path 40.681 at EM3.175, 40.422 at EM6.35,
 * 40.088 at EM12.70), and the nominal error grows with
 * lobe separation (neck g60 path 80.212), so neither a
 * carried start nor a bounded nominal correction is the
 * exact form. Null (fall back to the wire/nominal rapids
 * byte-identical) unless a split actually occurs: every
 * wire contributes at least one surviving contour and the
 * flown count exceeds the wire count. A wire whose offset
 * vanishes (offset-failed / tool-too-large) is
 * offsetfailedwire's form, excluded here; a single
 * surviving lobe prices as today. Also null on
 * absent/incomplete/all-null/bogus records, implausible
 * coordinates (hostile values never reach the offsetter
 * or invent rapids), or wallOff <= 0. Composition:
 * v426tabbedlobesplit / v426tabbedlobeentry read the same
 * record via lobeContourPerims for tab distribution and
 * the entry/helical/bottom-vertical terms — at stack time
 * one offset pass can return perims + starts, and this
 * exact path supersedes lobeentry's nominal extra-lobe
 * approach term. */
function lobeContourStarts(
  e: PlanInputLayer["est"],
  contours: number,
  wallOff: number,
): [number, number][] | null {
  const outlines = e.loop_outlines;
  if (!Array.isArray(outlines) || outlines.length !== contours) return null;
  if (!(wallOff > 0) || !Number.isFinite(wallOff)) return null;
  if (!outlines.some((o) => o !== null)) return null;
  const loops = e.loops;
  const starts: [number, number][] = [];
  for (let i = 0; i < contours; i++) {
    const rec = outlines[i]!;
    if (rec === null) {
      const loop = Array.isArray(loops) && loops.length === contours ? loops[i] : undefined;
      const s = loop?.start_mm;
      const v = loop?.offset_mm;
      if (
        !Array.isArray(s) || s.length !== 2 ||
        !Array.isArray(v) || v.length !== 2 ||
        !s.every((x) => typeof x === "number" && Number.isFinite(x) && Math.abs(x) <= 1e6) ||
        !v.every((x) => typeof x === "number" && Number.isFinite(x)) ||
        Math.hypot(v[0]!, v[1]!) > 4.001
      ) {
        return null;
      }
      starts.push([s[0]! - wallOff * v[0]!, s[1]! - wallOff * v[1]!]);
      continue;
    }
    if (!Array.isArray(rec)) return null;
    // Hostile coordinates never reach the offsetter.
    for (const r of rec) {
      if (!Array.isArray(r)) return null;
      for (let k = 1; k < r.length; k++) {
        const val = r[k];
        if (typeof val !== "number" || !Number.isFinite(val) || Math.abs(val) > 1e6) return null;
      }
    }
    const segs = outlineLoopSegs(rec);
    if (segs === null) return null;
    const lobes = offsetLoopAll({ layer: "", segs, closed: true }, -wallOff);
    if (lobes.length === 0) return null;
    for (const lobe of lobes) {
      if (!lobe.length) return null;
      const s = segStart(lobe[0]!);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || Math.abs(s.x) > 1e6 || Math.abs(s.y) > 1e6) {
        return null;
      }
      starts.push([s.x, s.y]);
      if (starts.length > 10000) return null;
    }
  }
  return starts.length > contours ? starts : null;
}


/** The placed-0 diagonal extra from the piecewise
 * first-segment record (v426firstsegpiecewise,
 * tabbedfirstseg §4.2 + grainfirstseg §4.2): a single
 * contour placing no tab flies its first bottom segment
 * diagonal from tabHeight to zBot, extra
 * hypot(seg, tabThick) - seg at feed. The flipped form
 * (conventional layer default or grain-aligned long
 * axis, decideLoopCutDirection's mirror) reads
 * first_seg_rev_pw_mm, else first_seg_pw_mm — the climb
 * seg is never priced for a flipped loop (it
 * under-prices), and a stored rev record without
 * loop_long_axis never invents a grain flip. Within the
 * record, a degenerate point piece [d, d, seg, 0] (a
 * sampled farthest-point jump) prices ahead of any
 * interval piece covering d (match tolerance 0.002 mm
 * for 3 dp record rounding); an interval piece prices
 * seg = a + b*d on [dLo, dHi]. A gap between pieces,
 * absent, or any hostile piece (non-finite, inverted,
 * a < 0, |b| > 7, dHi > 25, more than 8 pieces,
 * seg > contour perim — invented geometry is not a
 * discount) prices the bound tabThick/feed
 * byte-identical to base. Composition at the stack
 * merge: single-window first_seg_mm / first_seg_rev_mm
 * fall back between this record and the bound (flipped
 * rev-pw, else rev, else bound; climb pw, else climb,
 * else bound). */
function placed0PwDiagonalS(
  e: LayerEstimate,
  st: ToolplanSettings,
  d: number,
  contourPerim: number,
  tabThick: number,
  feed: number,
): number {
  const flipped =
    st.cut_direction === "conventional" ||
    (st.grain_direction != null && e.loop_long_axis === st.grain_direction);
  const rec = flipped ? e.first_seg_rev_pw_mm : e.first_seg_pw_mm;
  if (Array.isArray(rec) && rec.length >= 1 && rec.length <= 8 && d > 0) {
    let pointSeg: number | null = null;
    let intervalSeg: number | null = null;
    for (const piece of rec) {
      if (
        !Array.isArray(piece) || piece.length !== 4 ||
        !piece.every((v) => typeof v === "number" && Number.isFinite(v))
      ) {
        return tabThick / feed;
      }
      const [dLo, dHi, a, b] = piece as [number, number, number, number];
      if (
        dLo < 0 || dHi < dLo || dHi > 25 ||
        a < 0 || a > 10000 || Math.abs(b) > 7
      ) {
        return tabThick / feed;
      }
      if (dLo === dHi) {
        if (Math.abs(d - dLo) <= 0.002) pointSeg = a;
      } else if (d >= dLo && d <= dHi && intervalSeg === null) {
        intervalSeg = a + b * d;
      }
    }
    const seg = pointSeg ?? intervalSeg;
    if (seg !== null && seg > 0 && seg <= contourPerim + 0.01) {
      return (Math.hypot(seg, tabThick) - seg) / feed;
    }
  }
  // One decision (stack composition): absent / gap pw
  // falls back to the single-window record for the same
  // direction, else the bound (placed0DiagonalS).
  return placed0DiagonalS(e, st, d, contourPerim, tabThick, feed);
}

/** Profile, as generated: one contour traversal per level per
 * closed loop (later levels helical, priced at their true 3D
 * length), plus an entry plunge from clearance at every
 * level, the rapids that go with it, the level-0 lead-in ramp
 * on outer profiles (through-cuts ramp along the slot itself,
 * so no extra length there), and the bottom traversal
 * (flat at zBot tab-less; tabbed, flat either side of
 * each span with vertical lift/drop at plunge rate). */
export function estProfile(layer: PlanInputLayer, toolIn: PlanTool, st: ToolplanSettings, overcutIn = 0.0, allowanceIn = 0.0, leadInTotalMm?: number): number {
  const tool = guardedEstTool(toolIn);
  if (tool === null) return 0;
  // Allowance/overcut hostile forms (v426esthostiletools,
  // ring-count forms): allowance prices the generator
  // allowance>0 ? it : 0, clamped at the sheet cap;
  // overcut non-finite prices 0 (the generator offset at
  // a NaN wallOff forms no loop), finite clamps +-10000.
  const allowance = allowanceIn > 0 ? Math.min(allowanceIn, 10000) : 0;
  const overcut = Number.isFinite(overcutIn)
    ? Math.max(-10000, Math.min(10000, overcutIn))
    : 0;
  layer = guardedDescriptorLayer(layer);
  const e = layer.est;
  const perim = e.perimeter_mm ?? 0;
  const depth = depthMm(layer);
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const stepdown = Math.max(estStepdownMm(tool), 0.1);
  const gap = clearanceGapMm(layer, st);
  let contours = loopCount(layer);
  const tabs = tabsForLayer(layer, st);
  const useTabs = tabs !== null && tabs.thickness_mm < depth;
  const tabThick = useTabs ? tabs!.thickness_mm : 0.0;
  const levels = useTabs ? passes(depth - tabThick, stepdown) : passes(depth, stepdown);
  // The contour the generator cuts is the loop offset by toolR +
  // allowance: outward for an outer profile (the exact outward
  // factor at d = toolR + allowance, outerContourPerim — Steiner
  // per loop without the classifier fields; v426outerrough +
  // v426outersteiner composition, estFinish outer stays toolR),
  // inward for a through-cut (wallOff per loop, where wallOff
  // is the generator's inward offset -- toolR + allowance -
  // overcut - the 0.01 mm centreline nudge when an overcut
  // applies, exactly as buildProfile computes it). The planner
  // never emits a profile allowance (entry() hardcodes 0), so
  // allowance 0 prices exactly as before. The old through-cut term priced the
  // centreline (contourPerim = perim) -- the "centred" claim -- but
  // the generator never centres a too-wide tool (F10): it offsets
  // inward by the full tool radius for a fitting tool and by wallOff
  // for an overcut one, so the centreline over-priced the cut by
  // 2*pi*wallOff per loop per level (machined THROUGH_CUT: +3.99 s
  // on the contour+tab feed alone; kookabus P02: the phantom
  // closing chords in perim added another 44.54 s -- see the
  // segsPerimeter poly fix). The inward contour length is
  // perim - shrink*wallOff with the classifier's merged
  // loop-shrink sum (sharp rectangle 8, rounded 2*pi -- the
  // Steiner term this branch used to charge every outline,
  // over-pricing a sharp rectangle by (8-2*pi)*wallOff per
  // traversal: minimal 40x8 flown 70.600/level vs Steiner
  // 76.051), priced exactly as estFinish prices its inward
  // contour (wallOff == toolR + allowance when no overcut).
  // Without a shrink (stored ests predating the field) the
  // fallback is Steiner per loop (census + decision at
  // shrinkFactor, v426storedshrinkcensus); a stored or
  // hand-written hairpin shrink can still read ~7e15 (fresh
  // emission caps per loop, kookabus P02 now reads 26.97 over
  // 4 wires) and the linear model collapses -- fall back to
  // Steiner rather than clamp the contour to 0 and price the
  // cut free.
  const toolR = tool.dia_mm / 2.0;
  const wallOff = toolR + allowance - overcut - (overcut > 0 ? 0.01 : 0);
  let contourPerim: number;
  if (isThroughCut(layer)) {
    // shrinkFactor guard (v426shrinkguard composition): absent,
    // negative, non-finite or hairpin-exploded shrink prices
    // the Steiner factor, never an exploded/NaN contour.
    const shrunk = shrunkContourLen(perim, e.shrink ?? null, wallOff, e.tip_arcs, contours);
    contourPerim =
      aggregateTrimContour(layer, contours, wallOff) ??
      (shrunk > 0 ? shrunk : perim - 2 * Math.PI * wallOff * contours);
  } else {
    // No outward-failure record (v426outeroutwardfail
    // decision, offsetfailedwire §4.3): the generator's
    // trimming offsetLoopAll(loop, +toolR+allowance)
    // recovers the outer lobe of every simple outline
    // (census: 960 fuzz outlines + 15 fresh-classified
    // bench PROFILE_THRU outlines, 0 empty), so there is
    // no flown-0 outer form to price down. The
    // non-trimming loopOutwardMaxMm DOES vanish on
    // notched outlines the generator flies (U-notch4 max
    // 2.000 < R 3.175, 1 lobe flown) -- that is the
    // island form, whose generator uses offsetLoop;
    // gating here on it would zero flown contours, and a
    // record bisected on offsetLoopAll would read
    // never-empty on every producer form (PROFILE_THRU
    // is one simple face silhouette per part, merge
    // concatenates). Empty outward is degenerate-only
    // (bowtie/collinear, signed area 0, no producer).
    // Pinned in profile_outer_outward_fail.test.ts;
    // revisit if a producer emits a non-simple outer
    // wire or a simple outline with an empty trimming
    // outward offset.
    contourPerim = outerContourPerim(e, perim, contours, toolR + allowance);
  }
  const origContours = contours;
  // Vanishing wires, two proofs composed drop-once
  // (v426offsetfailedwire + v426profilevanishbundle +
  // v426profilehelicalvanish): a through-cut wire proven to
  // fly no lobe drops out of every term below — flat/entry/
  // tab bundle, helical delta, rapids starts, tab
  // distribution, bottom reposition — via effContours /
  // effContourPerim / flyingIdx over the ORIGINAL wire
  // indices (contours/contourPerim stay the merged record
  // form every other guard reads). Proofs, on complete
  // consistent loop_rings (length == loop_count, perim/
  // shrink sums matching the merged est within 3 dp):
  // (a) offset-failed: loop_rings[].lobe_collapse_mm, the
  // smallest wall offset proven empty on offsetLoopAll
  // itself (classifier bisection, ceil 3 dp), at or below
  // wallOff — collapse_mm alone must never zero a wire, a
  // pinched wire flies lobes past it; (b) collapse +
  // min-width: 0 <= collapse_mm <= wallOff AND
  // 0 < loops[].min_width_mm < 2*wallOff (no wallOff disc
  // fits the bbox, so offsetLoopAll recovers nothing),
  // additionally requiring complete consistent loops[]
  // (perimeters matching positionally, well-formed
  // notches). A wire proven by both drops once. Pinch-form
  // wires without min-width proof, the sliver band
  // (wallOff, wallOff+~0.03], hostile/absent/inconsistent
  // records, and outer profiles price exactly as before.
  // effContourPerim: bundle-only keeps the merged form's
  // own terms (linear contour_i share, or the Steiner
  // share under the Steiner fallback); any offset-failed
  // wire present prices survivors by their own
  // loopContourLen (trim/tip-aware), the offset-failed
  // form. All wires proven vanishing prices 0.
  let effContours = contours;
  let effContourPerim = contourPerim;
  let vanishFlags: boolean[] | null = null;
  let failedWires: Set<number> | null = null;
  if (isThroughCut(layer) && wallOff > 0 && contours >= 1) {
    const rings = e.loop_rings;
    const loopRecs = e.loops;
    const tol = 0.0015 * contours + 0.001;
    const ringsOk =
      Array.isArray(rings) &&
      rings.length === contours &&
      rings.every(
        (r) =>
          r !== null && typeof r === "object" &&
          typeof r.perim_mm === "number" && Number.isFinite(r.perim_mm) && r.perim_mm > 0 &&
          typeof r.shrink === "number" && Number.isFinite(r.shrink),
      ) &&
      Math.abs(rings.reduce((s, r) => s + r.perim_mm, 0) - perim) <= tol &&
      (e.shrink === undefined ||
        (Number.isFinite(e.shrink) &&
          Math.abs(rings.reduce((s, r) => s + r.shrink, 0) - e.shrink) <= tol));
    if (ringsOk) {
      const failed = rings.map((r) => {
        const lobe = r.lobe_collapse_mm;
        return (
          typeof lobe === "number" &&
          Number.isFinite(lobe) &&
          lobe > 0 &&
          lobe <= wallOff
        );
      });
      const loopsOk =
        Array.isArray(loopRecs) && loopRecs.length === contours &&
        rings.every(
          (r, i) =>
            Array.isArray(r.notches) &&
            r.notches.every(
              (n) =>
                n !== null && typeof n === "object" &&
                Number.isFinite(n.width_mm) && Number.isFinite(n.mouth_mm),
            ) &&
            loopRecs[i] !== null && typeof loopRecs[i] === "object" &&
            typeof loopRecs[i]!.perimeter_mm === "number" &&
            Number.isFinite(loopRecs[i]!.perimeter_mm) &&
            loopRecs[i]!.perimeter_mm > 0 &&
            Math.abs(loopRecs[i]!.perimeter_mm - r.perim_mm) <= 0.002,
        );
      const bundle = loopsOk
        ? rings.map((r, i) => {
            const c = r.collapse_mm;
            const mw = loopRecs![i]!.min_width_mm;
            return (
              typeof c === "number" && Number.isFinite(c) && c >= 0 && c <= wallOff &&
              typeof mw === "number" && Number.isFinite(mw) && mw > 0 && mw < 2 * wallOff
            );
          })
        : rings.map(() => false);
      const flags = rings.map((_, i) => failed[i]! || bundle[i]!);
      if (flags.some(Boolean)) {
        if (flags.every(Boolean)) return 0;
        vanishFlags = flags;
        effContours = contours - flags.filter(Boolean).length;
        if (failed.some(Boolean)) {
          effContourPerim = rings.reduce((s, r, i) => {
            if (flags[i]) return s;
            const c = loopContourLen(r.perim_mm, r.shrink, wallOff, r.trim_events, r.tip_arcs);
            return s + (c > 0 ? c : r.perim_mm - 2 * Math.PI * wallOff);
          }, 0);
        } else {
          const linearForm =
            plausibleShrink(e.shrink, contours) && perim - e.shrink * wallOff > 0;
          effContourPerim =
            contourPerim -
            rings.reduce(
              (s, r, i) =>
                flags[i]
                  ? s +
                    (linearForm
                      ? r.perim_mm - shrinkFactor(r.shrink) * wallOff
                      : r.perim_mm - 2 * Math.PI * wallOff)
                  : s,
              0,
            );
        }
        failedWires = new Set(failed.flatMap((v, i) => v ? [i] : []));
      }
    }
  }
  // Lobe-proven vanishing wires (v426pinchloberecord): a
  // pinch-form through-cut wire with minDim > dia carries no
  // min-width proof and collapse_mm collapses at the neck
  // whether lobes fly or not (kookabus P02 loop 1 collapse
  // 0.443 lobes 0 at EM1.59, P03 collapse 0.201 lobes 1 — no
  // collapse threshold separates). loop_rings[].lobe_
  // inradius_mm (grid upper bound, ceil 3 dp, an
  // upper bound) at/below wallOff proves no lobe flies, so
  // the whole bundle drops: contour levels+bottom, helical
  // delta, entry plunges, rapids over flying starts only,
  // tabs redistributed over flying loops, bottom reposition
  // over flying loops. Proof only on complete consistent
  // records (rings+loops positional, perim/shrink sums
  // within 3 dp rounding, empty notches as the classifier
  // emits on through-cuts) with collapse_mm <= wallOff and
  // lobe <= min_width/2 + 0.012 (geometric consistency: the
  // inradius cannot exceed half the bbox min dimension past
  // the ~0.01 sliver tolerance). Absent/hostile/inconsistent
  // records price as today; no vanishing wire leaves every
  // term byte-identical (eff == original). Composition:
  // profilevanishbundle/profilehelicalvanish drop the same
  // bundle on collapse+min-width proof — the stack unions
  // the vanishing sets and subtracts each wire once.
  const vanishing = new Set<number>(
    vanishFlags?.flatMap((v, i) => v ? [i] : []) ?? [],
  );
  if (isThroughCut(layer) && contours >= 1) {
    const rings = e.loop_rings;
    const loopsRec = e.loops;
    if (
      Array.isArray(rings) && rings.length === contours &&
      Array.isArray(loopsRec) && loopsRec.length === contours
    ) {
      const tol = 0.0015 * contours + 0.001;
      const perimSum = rings.reduce((s, r) => s + (r?.perim_mm ?? NaN), 0);
      const shrinkSum = rings.reduce((s, r) => s + (r?.shrink ?? NaN), 0);
      const consistent =
        rings.every(
          (r, i) =>
            plausibleRecordPerim(r?.perim_mm) &&
            Number.isFinite(r?.shrink) &&
            Array.isArray(r?.notches) && r.notches.length === 0 &&
            plausibleRecordPerim(loopsRec[i]?.perimeter_mm) &&
            Math.abs(loopsRec[i]!.perimeter_mm - r.perim_mm) <= 0.002 &&
            plausibleMinWidth(loopsRec[i]?.min_width_mm) &&
            plausibleRecordPoint(loopsRec[i]?.start_mm),
        ) &&
        Math.abs(perimSum - perim) <= tol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol));
      if (consistent) {
        rings.forEach((r, i) => {
          const lobe = r.lobe_inradius_mm;
          if (
            typeof lobe === "number" && Number.isFinite(lobe) &&
            lobe >= 0 && lobe <= wallOff &&
            typeof r.collapse_mm === "number" &&
            Number.isFinite(r.collapse_mm) &&
            r.collapse_mm >= 0 && r.collapse_mm <= wallOff &&
            lobe <= loopsRec[i]!.min_width_mm / 2 + 0.012
          ) {
            vanishing.add(i);
          }
        });
      }
    }
    const pinchOnly = [...vanishing].filter((i) => !vanishFlags?.[i]);
    if (pinchOnly.length > 0) {
      effContours = contours - vanishing.size;
      if (effContours === 0) {
        return 0;
      } else {
        // The vanishing share in the merged form's own terms:
        // linear contour_i under the plausible-shrink form,
        // Steiner share under the fallback.
        const mergedLinear =
          perim - shrinkFactor(e.shrink ?? null, contours) * wallOff > 0;
        let share = 0;
        for (const i of pinchOnly) {
          const r = rings![i]!;
          share += mergedLinear
            ? r.perim_mm - shrinkFactor(r.shrink) * wallOff
            : r.perim_mm - 2 * Math.PI * wallOff;
        }
        effContourPerim -= share;
      }
    }
  }
  // Lobe-split contours (v426tabbedlobeentry): a pinched
  // through-cut wire flies its offset lobes as separate
  // contours, so the contour-count terms below (helical
  // hypot, entry plunges, rapids, bottom reposition and
  // the tab placed/firstTab/placed-0 reads) price the
  // flown list, not loop_count, when est.loop_outlines
  // proves a split (lobeContourPerims). The XY contour
  // length above stays the merged contourPerim — its
  // per-lobe form is tabbedperloopperim's. Absent/bogus/
  // no-split records: flown == contours, byte-identical.
  const lobeRecord = isThroughCut(layer)
    ? lobeContourPerims(e, origContours, wallOff)
    : null;
  // Partial multi-loop vanishing proofs
  // (v426profilevanishloops, pocketvanishsibling §4.3),
  // unioned into the one vanishing/eff computation above
  // (bundle/offset-failed/pinch): perim_i <= 2*pi*wallOff
  // on complete consistent loop_rings (a wire containing a
  // wallOff disc is at least 2*wallOff wide in every
  // direction, so its perim exceeds 2*pi*wallOff — Crofton;
  // at or below, offsetLoopAll is empty), or a
  // loop_outlines wire whose own offset is empty. Partial
  // only for these proofs: a union vanishing every wire
  // prices as before (all-vanish zeroing is the pocket
  // sibling's); a wire already proven above drops once.
  // Each newly-proven wire's share leaves effContourPerim
  // in the merged form's own terms (linear contour_i, or
  // the Steiner share under the fallback); helical/rapids/
  // tab/reposition terms already read vanishing/flyingIdx.
  // Thin-rect rings-only and no-record forms carry no
  // sound proof and price as today.
  if (isThroughCut(layer) && contours > 1 && wallOff > 0 && Number.isFinite(wallOff)) {
    const rings = e.loop_rings;
    const tol = 0.0015 * contours + 0.001;
    if (
      Array.isArray(rings) &&
      rings.length === contours &&
      rings.every(
        (r) =>
          r !== null &&
          typeof r === "object" &&
          typeof r.perim_mm === "number" &&
          Number.isFinite(r.perim_mm) &&
          r.perim_mm > 0 &&
          typeof r.shrink === "number" &&
          Number.isFinite(r.shrink),
      ) &&
      Math.abs(rings.reduce((sum, r) => sum + r.perim_mm, 0) - perim) <= tol &&
      (e.shrink === undefined ||
        (Number.isFinite(e.shrink) &&
          Math.abs(rings.reduce((sum, r) => sum + r.shrink, 0) - e.shrink) <= tol))
    ) {
      const flags = rings.map(
        (r, i) =>
          r.perim_mm <= 2 * Math.PI * wallOff ||
          (lobeRecord?.outlineVanished[i] ?? false),
      );
      const newly = flags.flatMap((f, i) => (f && !vanishing.has(i) ? [i] : []));
      if (newly.length > 0 && vanishing.size + newly.length < contours) {
        const linearForm =
          plausibleShrink(e.shrink, contours) && perim - e.shrink * wallOff > 0;
        for (const i of newly) {
          const r = rings[i]!;
          effContourPerim -= linearForm
            ? r.perim_mm - shrinkFactor(r.shrink) * wallOff
            : r.perim_mm - 2 * Math.PI * wallOff;
          vanishing.add(i);
        }
        effContours = contours - vanishing.size;
      }
    }
  }
  // Entry/helical terms gate on a proven split. Under a
  // proven partial vanish they may read lobeRecord.perims
  // only when per-wire counts prove perims IS the flown
  // list — every survivor contributes >= 1 contour, every
  // vanishing wire 0 (verifier §5: a null serrated survivor
  // with contour_i <= 0 contributes none and its bundle
  // dropped, under by 5.530000; a null vanishing wire with
  // contour_i > 0 contributes one and its bundle stayed,
  // over by 5.235238; a count-only gate admits the swap of
  // the two). Otherwise effContours prices the bundle and
  // the wire-order loopContours the helical hypot. The split arm
  // must not bypass this: a split survivor plus a
  // perims-carrying vanishing wire is not provably flown.
  const perimsProvablyFlown =
    vanishing.size > 0 &&
    lobeRecord !== null &&
    lobeRecord.perWireCounts.every((n, i) =>
      vanishing.has(i) ? n === 0 : n >= 1,
    );
  const lobePerims =
    lobeRecord !== null &&
    lobeRecord.perims.length > 0 &&
    (vanishing.size > 0
      ? perimsProvablyFlown
      : lobeRecord.perims.length > contours &&
        lobeRecord.survivingWires === contours)
      ? lobeRecord.perims
      : null;
  const flown = lobePerims !== null ? lobePerims.length : effContours;
  const extraLobes = flown - effContours;
  // Flying wire indices (all wires without a vanishing
  // proof): tab distribution and coincident-start reads
  // run over these, never a vanishing wire
  // (v426profilevanishbundle §4.1 composition).
  const flyingIdx = Array.from({ length: contours }, (_, i) => i).filter(
    (i) => !vanishing.has(i),
  );
  // Vanishing through-cut (v426pocketvanishsibling,
  // vanishstepedge §4.2): buildProfile takes no deeper
  // regions, so no sibling step edge can rescue a vanishing
  // through-cut loop — the generator skips it whole
  // (tool_too_large, no moves, no entry) and there is no
  // siblings parameter to thread. When EVERY loop is
  // proven vanishing at wallOff the price is 0, not the
  // phantom plunge/rapid bundle over a non-positive
  // contour. Proof: consistent loop_rings with every
  // collapse in [0, wallOff] AND the ring bbox's min side
  // at/below 2*wallOff (collapse alone is the pinch
  // distance — a body+tab loop pinches at 5.023 yet its
  // body lobe flies at EM12.7 through offsetLoopAll, so
  // collapse without the bbox bound proves nothing here;
  // no filled-notch exception — buildProfile offsets the
  // raw loop), a single-loop inradius + 0.071 <= wallOff
  // (the estPocket grid bound), or a single-loop
  // contourPerim <= 0 (perim <= 2*pi*wallOff fits no ring).
  // Partial multi-loop vanishing prices as today (filed
  // remainder); bogus/absent records prove nothing.
  if (isThroughCut(layer) && wallOff > 0 && Number.isFinite(wallOff)) {
    const rings = e.loop_rings;
    let allVanish = false;
    if (rings !== undefined && rings.length === contours) {
      const tol = 0.0015 * contours + 0.001; // 3 dp rounding per record + merged
      const consistent =
        rings.every(
          (r) =>
            r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
            Number.isFinite(r.shrink) && r.shrink >= 0,
        ) &&
        Math.abs(rings.reduce((s, r) => s + r.perim_mm, 0) - perim) <= tol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) &&
            Math.abs(rings.reduce((s, r) => s + r.shrink, 0) - e.shrink) <= tol));
      allVanish =
        consistent &&
        rings.every(
          (r) =>
            typeof r.collapse_mm === "number" &&
            Number.isFinite(r.collapse_mm) &&
            r.collapse_mm >= 0 &&
            r.collapse_mm <= wallOff &&
            plausibleRecordBox(r.bbox_mm) &&
            Math.min(r.bbox_mm[2] - r.bbox_mm[0], r.bbox_mm[3] - r.bbox_mm[1]) <=
              2 * wallOff + 0.002,
        );
    }
    if (
      allVanish ||
      (contours === 1 &&
        ((e.inradius_mm !== undefined &&
          Number.isFinite(e.inradius_mm) &&
          e.inradius_mm + 0.071 <= wallOff) ||
          contourPerim <= 0))
    ) {
      return 0;
    }
  }
  // one contour traversal per level per loop (XY length; the
  // later-level helical correction follows)
  let total = (effContourPerim * levels) / feed;
  // Later levels descend helically along the contour itself
  // (buildProfile contourMoves(prevZ, bottomZ), z linear in
  // arc length), so each flies hypot(perim_i, drop_i), not
  // its XY length (capramp3d §4.2). The rough levels run to
  // depth - tabThick (roughBot), so drop_i is stepdown except
  // a partial last level. Priced as the delta over the XY
  // term above — algebraically the hypot form replacing it.
  // Per-loop contours when the est carries them
  // (v426helicalunequal, helical3d §4.1): hypot is convex in
  // perim, so even-splitting the merged contour under-prices
  // unequal loops (10+190 at drop 3 fly 200.464, even split
  // 200.090). loop_rings (classifier-emitted per through-cut
  // wire, merge-concatenated) prices contour_i exactly —
  // through-cut perim_i - shrinkFactor(shrink_i)*wallOff (a
  // hairpin shrink_i prices Steiner for that loop only, the
  // merged contour above keeps its all-Steiner fallback),
  // outer perim_i + (contourPerim - perim)/contours (equal
  // outward-factor share; the per-loop factor is not
  // carried — v426helicalouterfactor decision: exact only
  // when the per-loop factors F_i are equal, synthetic
  // bound 0.007174 s/later level at F = 0/2*pi, perim_i
  // 10/190, EM6.35, but no producer emits a multi-loop
  // outer profile — PROFILE_THRU is one silhouette wire
  // per part, loop_count 1, no loop_rings/loops (16/16
  // stored bench outer layers), and a scalar F_i would
  // still miss that loop's d-windowed kink excess, notch
  // trim correction, and per-loop 2*pi cap. Pinned in
  // profile_helical_outer_factor.test.ts; revisit if a
  // producer ever emits loop_count > 1 outer or loop_rings
  // on one, carrying per-loop descriptors then). Records
  // price only when complete and
  // consistent (length == contours > 1, perim/shrink sums
  // match the merged est within 3 dp rounding — the
  // estFinish attribution guard); without them,
  // loops[].perimeter_mm prices the same sum with the equal
  // offset share, and with neither the even split stands,
  // guarded on contourPerim > 0 so a degenerate through-cut
  // the generator skips prices no helical length. A
  // per-loop contour_i <= 0 is a loop the generator skips:
  // it contributes no helical length (the even split
  // resurrects phantom length for it). A vanishing wire
  // with contour_i > 0 likewise contributes none
  // (v426profilehelicalvanish): collapse_mm <= wallOff
  // alone is not the proof here — buildProfile flies
  // offsetLoopAll, which recovers lobes where the
  // whole-loop offsetLoop behind collapse_mm has failed
  // (notched 40x20 collapse 2.501 flies 2 lobes at
  // wallOff 3.175; kookabus P03 collapse 0.201 flies 1 at
  // 0.794) — so the skip also requires the wire's bbox min
  // dimension (loops[].min_width_mm, emitted per wire in
  // loop_rings order) under 2*wallOff, the generator's
  // tool_too_large branch: no wallOff disc fits the bbox,
  // no lobe exists. Kookabus P02 loop 2 at EM1.59
  // (collapse 0.019, minDim 1.438 < 1.5875) is the real
  // instance; pinch forms without the min-width proof
  // stay priced. Level 0 stays XY
  // here: outer contours run flat after the lead-in ramp,
  // through-cuts ramp along the slot (the ramp terms' own
  // pricing, below).
  // Per-loop contours, hoisted: the tabbed bottom block
  // below distributes tabs over the same contours
  // (v426tabbedperloopperim).
  // A proven lobe split prices the helical hypot over
  // the lobe perimeters (v426tabbedlobeentry), ahead of
  // the per-wire loop_rings/loops forms.
  let loopContours: number[] | null = lobePerims;
  const pinchVanishing = vanishing;
  {
    const roughDepth = depth - tabThick;
    const tol = 0.0015 * contours + 0.001; // 3 dp rounding per record + merged
    const rings = e.loop_rings;
    if (vanishing.size > 0 && Array.isArray(rings) && rings.every((r) => r !== null && typeof r === "object")) {
      // Vanishing wires contribute no helical length;
      // loopContours stays in original wire order (the
      // helical loop and tab distribution skip vanishing
      // indices), survivors price their own contour_i
      // (validated complete/consistent above).
      loopContours = rings.map((r) =>
        loopContourLen(r.perim_mm, r.shrink, wallOff, r.trim_events, r.tip_arcs),
      );
    }
    let ringsConsistent = false;
    if (contours >= 1 && Array.isArray(rings) && rings.length === contours && rings.every((r) => r !== null && typeof r === "object")) {
      const perimSum = rings.reduce((s, r) => s + r.perim_mm, 0);
      const shrinkSum = rings.reduce((s, r) => s + r.shrink, 0);
      ringsConsistent =
        rings.every(
          (r) =>
            r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
            // A negative shrink_i cannot be genuine
            // (loopShrink is abs-valued): the record set is
            // bogus and prices as absent
            // (v426ramphorizshrinkdist composition over the
            // tabbedperloopperim Steiner substitution).
            Number.isFinite(r.shrink) && r.shrink >= 0,
        ) &&
        Math.abs(perimSum - perim) <= tol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol));
      if (ringsConsistent && contours > 1 && loopContours === null) {
        loopContours = rings.map((r) =>
          isThroughCut(layer)
            ? loopContourLen(r.perim_mm, r.shrink, wallOff, r.trim_events, r.tip_arcs)
            : r.perim_mm + (contourPerim - perim) / contours,
        );
      }
    }
    // Vanishing wires (see above): complete, consistent
    // rings AND loops[], positionally the same wires
    // (perimeters match per index), well-formed notches,
    // 0 <= collapse_mm <= wallOff, and
    // 0 < min_width_mm < 2*wallOff. Anything absent or
    // hostile is no proof and prices as today. The
    // single-loop form reads here only; loopContours stays
    // multi-loop, so a non-vanishing single ring prices
    // the even split exactly as before.
    let helicalVanishing: boolean[] | null = null;
    if (
      isThroughCut(layer) &&
      lobePerims === null &&
      ringsConsistent &&
      rings !== undefined &&
      e.loops !== undefined &&
      e.loops.length === contours &&
      e.loops.every(
        (l, i) =>
          l.perimeter_mm > 0 &&
          Number.isFinite(l.perimeter_mm) &&
          Math.abs(l.perimeter_mm - rings[i]!.perim_mm) <= 0.0015,
      )
    ) {
      helicalVanishing = rings.map((r, i) => {
        const w = e.loops![i]!.min_width_mm;
        const trimProves =
          plausibleTrimEvents(r.trim_events, r.perim_mm) &&
          trimContourLen(r.perim_mm, r.shrink, wallOff, r.trim_events) > 0;
        return pinchVanishing.has(i) || (
          !trimProves &&
          Array.isArray(r.notches) &&
          r.notches.every(
            (n) => n !== null && typeof n === "object" &&
              Number.isFinite(n.width_mm) && Number.isFinite(n.mouth_mm),
          ) &&
          typeof r.collapse_mm === "number" &&
          Number.isFinite(r.collapse_mm) &&
          r.collapse_mm >= 0 &&
          r.collapse_mm <= wallOff &&
          typeof w === "number" &&
          Number.isFinite(w) &&
          w > 0 &&
          w < 2 * wallOff &&
          !(
            plausibleTrimEvents(r.trim_events, r.perim_mm) &&
            trimContourLen(r.perim_mm, r.shrink, wallOff, r.trim_events) > 0
          )
        );
      });
    }
    if (
      loopContours === null &&
      contours > 1 &&
      Array.isArray(e.loops) &&
      e.loops.length === contours &&
      e.loops.every(
        (l) =>
          l != null &&
          typeof l.perimeter_mm === "number" &&
          l.perimeter_mm > 0 &&
          Number.isFinite(l.perimeter_mm),
      )
    ) {
      const perimSum = e.loops.reduce((s, l) => s + l.perimeter_mm, 0);
      if (Math.abs(perimSum - perim) <= tol) {
        loopContours = e.loops.map((l) => l.perimeter_mm + (contourPerim - perim) / contours);
      }
    }
    // Helical skip is the union: bundle/offset-failed
    // proof above, or the helical-only proof here (records
    // the bundle guard rejects, e.g. malformed notches).
    const helicalSkip = (i: number) =>
      vanishing.has(i) || helicalVanishing?.[i] === true;
    for (let li = 1; li < levels; li++) {
      const drop = Math.min((li + 1) * stepdown, roughDepth) - li * stepdown;
      if (loopContours !== null) {
        for (let i = 0; i < loopContours.length; i++) {
          const c = loopContours[i]!;
          if (c > 0 && !helicalSkip(i)) total += (Math.hypot(c, drop) - c) / feed;
        }
      } else if (contourPerim > 0 && !helicalSkip(0)) {
        const perContour = contourPerim / contours;
        total += (contours * (Math.hypot(perContour, drop) - perContour)) / feed;
      } else if (effContourPerim > 0 && effContours > 0) {
        const perContour = effContourPerim / effContours;
        total += (effContours * (Math.hypot(perContour, drop) - perContour)) / feed;
      }
    }
  }
  // entry plunges: level 0 feeds to zTop + 0.5, later levels to
  // the previous level (gap + li * stepdown of plunge-rate feed)
  let plungeS = (gap - 0.5) / plunge;
  for (let li = 1; li < levels; li++) {
    plungeS += (gap + li * stepdown) / plunge;
  }
  total += flown * plungeS;
  // rapids: per level, one vertical retract per loop (the
  // inter-loop retracts plus the final one) and one horizontal
  // approach per loop. Finding-6 start_mm (V4.24): when the
  // classifier emitted the loops' starts, the horizontal
  // approaches price the TRUE path the generator rapids —
  // `path` = Σ consecutive start distances (the inter-loop
  // jumps, once per level) and `ret` = last start → first
  // start (the level-boundary return — V4's buildProfile
  // traverses the contours in the SAME order every level, it
  // does not snake, so the boundary jump is real; V3's model
  // omits it because V3's comment assumes the snake order
  // alternates per level). The level-0 first approach stays
  // nominal: the previous op's end is invisible to the layer
  // estimator (E3's domain — the through-cut carries no
  // bbox_mm in V4, so E3's travel proxy skips it). Without
  // the starts (or when their count disagrees with the loop
  // count) the nominal stands. Vanishing wires fly no
  // rapids: path/ret run over the flying starts only
  // (loops[] is positional against loop_rings, both wire
  // order); malformed/implausible flying starts fall back
  // to the nominal approach per flying loop.
  // count) the nominal stands. Offset-failed wires fly no
  // rapids: their starts drop from path/ret (loops[] is
  // positional against loop_rings, both wire order).
  const loops =
    failedWires !== null &&
    Array.isArray(e.loops) &&
    e.loops.length === contours + failedWires.size
      ? e.loops.filter((_, i) => !failedWires!.has(i))
      : e.loops;
  // count) the nominal stands. A bogus start on any record
  // (null/NaN/short/non-array/coerced/huge, stored or
  // hand-written — tabstartdrop §4.6, v426bogusstartnull)
  // likewise prices the nominal whole: the unguarded read
  // crashed on null, priced NaN/Infinity on non-finite or
  // short forms, and invented rapids on coerced/huge
  // coordinates. plausibleRecordPoint is the island/child
  // record guard (exactly two finite numbers, |v| <= 1e6
  // sheet cap); a partial path over the surviving starts
  // would invent the missing leg, so the set stands or
  // falls together. Legit classifier starts are finite
  // pairs inside the sheet and price unchanged.
  // With a vanishing wire the rapids run over flying starts
  // only (proof required complete loops[], so starts exist);
  // all-vanishing prices no rapid at all.
  const flyingStarts =
    vanishing.size > 0 && Array.isArray(loops)
      ? loops.filter((_, i) => !vanishing.has(i)).map((l) => l?.start_mm)
      : null;
  const hasStarts =
    vanishing.size > 0
      ? flyingStarts !== null &&
        effContours > 0 &&
        flyingStarts.every((pt) => plausibleRecordPoint(pt))
      : Array.isArray(loops) &&
        loops.length === contours &&
        contours > 0 &&
        loops.every((l) => isRecord(l) && plausibleRecordPoint(l.start_mm));
  let path = 0;
  let ret = 0;
  if (hasStarts) {
    const starts = flyingStarts ?? loops!.map((l) => l.start_mm);
    for (let i = 1; i < starts.length; i++) {
      path += Math.hypot(
        starts[i]![0] - starts[i - 1]![0],
        starts[i]![1] - starts[i - 1]![1],
      );
    }
    const first = starts[0]!;
    const last = starts[starts.length - 1]!;
    ret = Math.hypot(last[0] - first[0], last[1] - first[1]);
  }
  // Lobe-split contours (v426lobestartrecord): when
  // est.loop_outlines proves a split, the horizontal
  // approaches price the exact flown path/return over the
  // lobe starts (lobeContourStarts) instead of the wire
  // jumps plus a nominal extra lobe — BIG path 40.422 per
  // level where the wire form prices 0 and the nominal
  // form 20. The level-0 first approach stays nominal.
  // Entry/retract/helical/bottom-vertical terms over the
  // lobes are v426tabbedlobeentry's; only the horizontal
  // path is priced here. Absent/bogus/no-split records:
  // lobePath null, byte-identical.
  let lobePath: number | null = null;
  let lobeRet = 0;
  // A vanishing wire's outline start is phantom (it flies
  // no lobe); lobe starts price only with no vanishing
  // proof, the wire-form path/ret above otherwise.
  if (isThroughCut(layer) && vanishing.size === 0) {
    const starts = lobeContourStarts(e, contours, wallOff);
    if (starts !== null) {
      lobePath = 0;
      for (let i = 1; i < starts.length; i++) {
        lobePath += Math.hypot(starts[i]![0] - starts[i - 1]![0], starts[i]![1] - starts[i - 1]![1]);
      }
      const first = starts[0]!;
      const last = starts[starts.length - 1]!;
      lobeRet = Math.hypot(last[0] - first[0], last[1] - first[1]);
    }
  }
  for (let li = 0; li < levels; li++) {
    const levelDepth = Math.min((li + 1) * stepdown, depth - tabThick);
    total += (flown * (gap + levelDepth)) / RAPID_MM_S;
    // Wire starts price the wire jumps; an extra lobe's
    // start is invisible to the est, so its approach is
    // the nominal APPROACH_MM (the no-starts form).
    // All-vanishing (flown 0) prices no rapid.
    total += (flown === 0 ? 0 : lobePath !== null
      ? (li === 0 ? APPROACH_MM : lobeRet) + lobePath
      : hasStarts ? (li === 0 ? APPROACH_MM : ret) + path + extraLobes * APPROACH_MM : flown * APPROACH_MM) / RAPID_MM_S;
  }
  // level-0 lead-in ramp on outer profiles (from outside the part
  // to the contour start; through-cuts ramp along the slot).
  // The generator caps this approach against the neighbour
  // OUTLINE (capLeadIn, geometry/lead_in.ts — shared, so the
  // priced cap is the flown cap). planTools threads the
  // capped length here as leadInTotalMm when the plan is
  // placed and every neighbour outline is known
  // (est.outline_segs, v426outlinethread — retiring the
  // v426caprampprice decision record: census container cap
  // 17.700/25.400 over 0.2567 s, real/eight 11.350/12.700,
  // mean 0.075 s/job). The threaded value is the SUM over
  // contours (v426outlinemultiloopcap: a merged multi-loop
  // profile caps each contour from its own
  // est.profile_anchors record — generator-probed caps
  // 5.650 + 12.700 = 18.350 vs the full 25.400, 0.235 s at
  // feed 30); single-loop the sum is the one cap, unchanged.
  // Without a threaded total (stored/old layers, pre-layout
  // pre-plans, unknown neighbour, incomplete anchor/outline
  // records) the full ramp stands; the bbox-rect cap is
  // never priced (rectCap <= outlineCap under-prices where
  // the outline recedes from its bbox corner). A threaded
  // total outside [0, contours * rampLen] is clamped — it
  // can only shorten the ramps.
  if (!isThroughCut(layer)) {
    const rampLen = Math.max(2 * tool.dia_mm, 10.0);
    const leadInTotal =
      leadInTotalMm !== undefined && Number.isFinite(leadInTotalMm)
        ? Math.max(0, Math.min(contours * rampLen, leadInTotalMm))
        : contours * rampLen;
    total += leadInTotal / feed;
  }
  // Bottom traversal: one more full contour, and a
  // reposition per loop (none when the layer is a single
  // loop — the tool already ends at its start). Without
  // tabs it flies flat at zBot, clearing the final helical
  // descent's ramp floor (v426tablesszbot), and the XY term
  // below is exact. With tabs the traversal rides flat at
  // zBot + tabThick inside the radius-extended spans and
  // flat at zBot outside, with a VERTICAL feed move at
  // every span boundary (tabbedContourMoves) — Z-only feed
  // flies at plunge rate, so the verticals price at
  // plunge, not as a ramp hypot over the span at feed
  // (the B23 ramp claim this comment used to make; no ramp
  // is generated, v426tabbedbottom). Transition count:
  // tabs distributed exactly as distributeTabs does over
  // the flown contours (perimeter share, fit cap
  // floor(perim/(1.5*length)), fix up/down on the longest
  // loop) — over the per-loop contours above when records
  // carry them (v426tabbedperloopperim: the even split
  // misplaces placed/transitions/first-tab whenever the
  // fit cap or full-coverage bound binds on one loop
  // only; positive contours only, a contour_i <= 0 loop
  // is generator-skipped and places no tabs), else over
  // the even split, byte-identical for stored/old layers
  // without records. Equal-spaced
  // extended spans (length + 2*toolR) either cover the
  // whole loop (spacing <= extended length, atoms all at
  // tab height, 0 transitions) or give 2 per placed tab. A
  // single contour also drops from the descent's tabHeight
  // end at its start — first-atom-in-tab iff spacing <=
  // extended length, the full-coverage case — so 2n+1
  // whenever transitions occur; multi-contour loops are
  // repositioned and plunged to the first atom's z (the
  // reposition term below), so 2n — except a provably
  // coincident return pair, whose first contour drops
  // from tabHeight like the single contour
  // (v426tabstartdrop, below). Guarded on
  // contourPerim > 0 so a degenerate through-cut the
  // generator skips prices no verticals.
  // Placed-0 / full-coverage (v426tabbedplaced0): a single
  // contour placing no tab (fit cap, count <= 0, or length
  // <= 0.01 filtering every span in tabSpans) has empty
  // lifted spans, so tabbedContourMoves falls through to
  // contourMoves(zBot, zBot) flown from the descent's
  // tabHeight end at the start — the first segment is
  // diagonal hypot(seg, tabThick) at feed, extra
  // hypot(seg,tabThick)-seg over the XY term. With the
  // classifier's first_seg_mm record seg prices exact at
  // the offset distance (wallOff through, toolR +
  // allowance outer); without it the bound tabThick/feed
  // is priced (extra < tabThick for every seg > 0; 8x8
  // slot seg 1.650 extra 0.0093 s vs bound 0.0333 s at
  // feed 30; count-0 100x8 seg 93.650 extra 0.0002 s —
  // v426tabbedfirstseg, placed0DiagonalS). Multi-contour placed-0
  // loops are repositioned and plunged to zBot (entryZ,
  // firstTab false) and fly flat exact — no bound.
  // Full-coverage spans ride flat at tabHeight and never
  // reach zBot, but the XY length flown is contourPerim,
  // so the term below is exact and no vertical/diagonal
  // is owed (multi-contour plunge to tabHeight is the
  // reposition term's own accounting). Bench census: no
  // single placed-0, no full-coverage loop in any plan.
  // Full-coverage loops also end at tabHeight, so the
  // reposition retract rapid over-prices by
  // fullLoops * tabThick / RAPID_MM_S on top of the
  // plunge subtraction (v426tabbedretractrapid composed
  // with v426tabbedreposition: same loops counted, combined
  // correction fullLoops*tabThick*(1/RAPID + 1/plunge);
  // placed-0 / skipped loops excluded from both counts).
  {
    total += effContourPerim / feed;
    // Coincident return pair (v426tabstartdrop): when the
    // first contour's start coincides with the last descent
    // contour's start, the bottom pass does not reposition
    // it and tabbedContourMoves starts at the descent's
    // tabHeight end — a first atom outside a span drops
    // tabThick vertically at plunge rate (+1 transition
    // below), a placed-0 first contour flies its first
    // segment diagonal (tabThick/feed bound). A later
    // coincident contour flies neither: the previous
    // traversal ends at zBot whenever the first atom is
    // outside (first-out implies last-out), so its emitted
    // drop is zero-length. Full-coverage (first atom in
    // span) flies no drop. Provable only from equal
    // start_mm AND equal finite offset_mm on the return
    // pair (flown start = start_mm - wallOff*offset_mm);
    // absent/bogus records price as today. The skipped
    // reposition plunge itself is v426tabbedcoincidentstart.
    const startDropPair = (v: unknown): v is [number, number] =>
      Array.isArray(v) && v.length === 2 &&
      Number.isFinite(v[0]) && Number.isFinite(v[1]);
    const firstFlying = flyingIdx[0] ?? 0;
    const lastFlying = flyingIdx[flyingIdx.length - 1] ?? 0;
    const coincidentReturn =
      effContours > 1 && flown === effContours && hasStarts &&
      startDropPair(loops![firstFlying]!.start_mm) &&
      startDropPair(loops![lastFlying]!.start_mm) &&
      startDropPair(loops![firstFlying]!.offset_mm) &&
      startDropPair(loops![lastFlying]!.offset_mm) &&
      loops![firstFlying]!.start_mm[0] === loops![lastFlying]!.start_mm[0] &&
      loops![firstFlying]!.start_mm[1] === loops![lastFlying]!.start_mm[1] &&
      loops![firstFlying]!.offset_mm![0] === loops![lastFlying]!.offset_mm![0] &&
      loops![firstFlying]!.offset_mm![1] === loops![lastFlying]!.offset_mm![1];
    if (useTabs && (lobePerims !== null || effContourPerim > 0) && tabThick > 0 &&
        tabs!.length_mm <= 0.01 && (flown === 1 || coincidentReturn)) {
      // Single flown contour: exact first-seg record for
      // its direction when present; coincident return pair:
      // bound only — the records are not loop 0's segment
      // there.
      total += flown === 1
        ? placed0PwDiagonalS(
            e,
            st,
            isThroughCut(layer) ? wallOff : toolR + allowance,
            effContourPerim,
            tabThick,
            feed,
          )
        : tabThick / feed;
    }
    let fullLoops = 0;
    const fullLoopIdx = new Set<number>();
    let tabPerimCount = -1;
    // Tab distribution reads the flown contour list:
    // lobeRecord.perims whenever the loop_outlines record
    // is complete (v426tabbedlobesplit, single-lobe and
    // vanished-wire cases included), else the positive
    // per-loop contours (v426tabbedperloopperim), else the
    // even split. The entry terms above gate stricter
    // (proven split only, v426tabbedlobeentry). One
    // exception (v426profilevanishloops verifier §5): under
    // a proven partial vanish whose per-wire counts reject
    // perims as the flown list, perims is KNOWN wrong for
    // tabs too (serrated survivor omitted / vanishing wire
    // included), so distribution falls back to the positive
    // vanishingContours via loopContours below. Without a
    // vanishing proof the ungated read stands pre-existing
    // (battery §4 residual: the same omission/inclusion is
    // unprovable there, and tabbedlobesplit's
    // single-lobe/vanished-wire forms price on it).
    // An empty perims list is an offset-failed wire: tab
    // distribution over no flown contours prices no tab
    // verticals (tabbedlobesplit vert-0 form).
    // With a vanishing proof, lobeRecord.perims is the
    // flying list only when per-wire counts prove it
    // (lobePerims gate above); a rejected perims is known
    // wrong for tabs too, so distribution falls back to
    // the flying per-loop contours / even split
    // (v426profilevanishbundle §4.1).
    const tabPerims =
      vanishing.size > 0 && lobePerims === null
        ? null
        : lobeRecord !== null &&
            (vanishing.size === 0 || lobeRecord.survivingWires === effContours)
          ? lobeRecord.perims
          : null;
    if (
      useTabs &&
      tabs!.length_mm > 0.01 &&
      (tabPerims !== null || effContourPerim > 0)
    ) {
      const perims =
        tabPerims ??
        (loopContours !== null
          ? loopContours.filter((c, i) => c > 0 && !vanishing.has(i))
          : Array.from({ length: effContours }, () => effContourPerim / effContours));
      const length = tabs!.length_mm;
      const totalPerim = perims.reduce((a, b) => a + b, 0);
      tabPerimCount = perims.length;
      const placed = perims.map((per) => {
        if (totalPerim <= 0) return 0;
        const maxFit = Math.floor(per / (length * 1.5));
        return Math.max(
          0,
          Math.min(Math.round((tabs!.count * per) / totalPerim), maxFit),
        );
      });
      let placedTotal = placed.reduce((a, b) => a + b, 0);
      const order = perims
        .map((per, i) => i)
        .sort((a, b) => perims[b]! - perims[a]!);
      for (const i of order) {
        if (placedTotal >= tabs!.count) break;
        const maxFit = Math.floor(perims[i]! / (length * 1.5));
        const add = Math.min(tabs!.count - placedTotal, maxFit - placed[i]!);
        if (add > 0) { placed[i]! += add; placedTotal += add; }
      }
      for (const i of order) {
        if (placedTotal <= tabs!.count) break;
        const cut = Math.min(placedTotal - tabs!.count, placed[i]!);
        placed[i]! -= cut; placedTotal -= cut;
      }
      let transitions = 0;
      perims.forEach((per, i) => {
        const n = placed[i]!;
        if (n > 0 && per / n > length + 2 * toolR) transitions += 2 * n;
        else if (n > 0) { fullLoops += 1; fullLoopIdx.add(i); }
      });
      if (perims.length === 1 && transitions > 0) transitions += 1;
      // Coincident return pair (v426tabstartdrop): +1 drop
      // when the first contour's first atom is outside a
      // span (placed > 0, spacing past the extended span);
      // perims[0] is the first contour only when the tab
      // list aligns with the contours (no lobe split —
      // coincidentReturn already requires flown ===
      // contours — and no positive-filter shift).
      if (
        coincidentReturn &&
        perims.length === effContours &&
        placed[0]! > 0 &&
        perims[0]! / placed[0]! > length + 2 * toolR
      ) {
        transitions += 1;
      }
      total += (transitions * tabThick) / plunge;
      if (
        tabThick > 0 &&
        placed[0] === 0 &&
        (perims.length === 1 || (coincidentReturn && perims.length === effContours))
      ) {
        total += perims.length === 1
          ? placed0PwDiagonalS(
              e,
              st,
              isThroughCut(layer) ? wallOff : toolR + allowance,
              effContourPerim,
              tabThick,
              feed,
            )
          : tabThick / feed;
      }
    }
    if (flown > 1) {
      // Bottom-pass reposition: the tool re-enters each
      // flown contour from the opposite end — one return
      // (last start → first) plus the inter-loop path
      // (Finding-6, V3's `approach_len += path + ret`).
      // Extra lobes approach at the nominal APPROACH_MM.
      // With no starts the nominal stands. The retract
      // rapid is tabThick shorter per full-coverage loop
      // (tabHeight exit, above; v426tabbedretractrapid).
      // Coincident contour starts
      // (v426tabbedcoincidentstart): buildProfile skips the
      // reposition entirely (retract, horizontal, plunge)
      // when the tool already sits at the contour start,
      // exactly for the cyclic consecutive pairs whose
      // contour starts coincide. Provable from stored
      // fields only when the pair's loops[] records carry
      // equal start_mm AND equal finite offset_mm (flown
      // contour start = start_mm - wallOff*offset_mm, so
      // equal pairs coincide at any wallOff;
      // differing/absent/bogus offsets prove nothing and
      // price as today). Guarded on contourPerim > 0, and
      // on flown === contours: a proven lobe split flies
      // lobe starts the loops[] records do not name, so
      // coincidence is unprovable there. A skipped loop
      // flies no reposition, so it is also excluded from
      // the full-coverage corrections (its tabHeight exit
      // shortens no retract that never happens) when the
      // tab perim list aligns with the contours.
      // Outer coincident starts (v426outercoincidentstart
      // decision): outer (non-through-cut) contour-start
      // coincidence has no sound stored proof (3dp anchors,
      // tie-flip starts 31.459 apart); nominal stands, safe
      // over-price. Pinned profile_outer_coincident_start.
      // Degenerate adjacency (v426degenerateadjacency): a
      // per-loop contour_i <= 0 through-cut loop is
      // generator-skipped (the tab/helical reads above
      // already treat it so), so the cyclic pairs are the
      // FLOWN adjacency over the positive-contour indices
      // — coincident neighbours of a degenerate loop skip,
      // a pair naming the degenerate loop itself does not,
      // and a single survivor's self-pair skips (the
      // descent ends at its start). Skip indices stay in
      // contour space. Gated on no lobe record: split/
      // vanish lobe adjacency is the derived lobe-start
      // form (v426lobestartskip), and the degenerate
      // loop's own reposition count is the partial-vanish
      // composition — flown still charges contours here.
      // No per-loop contours (even split) or an outer
      // profile (offset outward, nothing vanishes): wire
      // adjacency, byte-identical.
      const coincidentSkipIdx = new Set<number>();
      if (hasStarts && effContourPerim > 0 && flown === effContours) {
        // Union adjacency: flying wires (vanish proofs)
        // further filtered to positive per-loop contours
        // on the degenerate gate (through-cut, no lobe
        // record, per-loop contours known); skip index is
        // the adjacency rank (= tab perims rank), so count
        // and full-coverage exclusion stay aligned.
        const adjacency =
          isThroughCut(layer) && lobeRecord === null &&
          loopContours !== null && loopContours.length === contours
            ? flyingIdx.filter((i) => loopContours![i]! > 0)
            : flyingIdx;
        for (let pos = 0; pos < adjacency.length; pos++) {
          const i = pos;
          const a = loops![adjacency[(pos + adjacency.length - 1) % adjacency.length]!]!;
          const b = loops![adjacency[pos]!]!;
          const ao = a.offset_mm;
          const bo = b.offset_mm;
          if (
            a.start_mm[0] === b.start_mm[0] &&
            a.start_mm[1] === b.start_mm[1] &&
            finitePair(ao) &&
            finitePair(bo) &&
            ao[0] === bo[0] &&
            ao[1] === bo[1]
          ) {
            coincidentSkipIdx.add(i);
          }
        }
      }
      const coincidentSkips = coincidentSkipIdx.size;
      const repositionedFullLoops = tabPerimCount === effContours
        ? [...fullLoopIdx].filter((i) => !coincidentSkipIdx.has(i)).length
        : fullLoops;
      total +=
        (flown - coincidentSkips) *
          ((gap + depth) / RAPID_MM_S + (gap + depth) / plunge) -
        (repositionedFullLoops * tabThick) / plunge -
        (repositionedFullLoops * tabThick) / RAPID_MM_S +
        (lobePath !== null ? 0 : hasStarts ? path + ret : flown * APPROACH_MM) / RAPID_MM_S;
    }
    if (lobePath !== null) {
      // Bottom traversal reposition jumps (v426lobestart-
      // record): the descent ends at the last lobe's start,
      // so the bottom pass rapids ret + path over the lobe
      // starts (tabbed and tab-less alike) — priced even
      // when one wire split (contours == 1, no wire-form
      // reposition term above). The reposition verticals /
      // plunges per lobe are v426tabbedlobeentry's.
      total += (lobePath + lobeRet) / RAPID_MM_S;
    }
  }
  // Never negative seconds (v426esthostiletools): a
  // degenerate contour term can pull the total below 0
  // (through-cut dia 10000 clamp form -2080.252 on base);
  // the generator skips such a loop, pricing nothing.
  return Math.max(0, total);
}

/** Island host inference by strict ring-bbox containment
 * (v426islandhostinfer + v426recordedgapinfer, one shared
 * proof, never forked): an island with no loop_index inside
 * exactly one loop_rings bbox belongs to that loop — an
 * island lies inside its host loop, which lies inside the
 * host bbox, so unique containment is the host, reentrant
 * proving face or not. Two arms: (a) wall_gap_mm absent/
 * invalid — the planner/estimator read the inferred host's
 * bbox gap; (b) recorded wall_gap_mm > 0.01 consistent
 * with that host (<= its bbox side gap + 0.002 — a larger
 * recorded value cannot be the gap to that host) — the
 * recorded gap is then the clip proof for that host
 * exactly as attributed (a reentrant gap, bbox gap 20 /
 * recorded 6, is never inferred away by the wide bbox).
 * Bounds, never invented: loop_index absent (bogus present
 * never infers), recorded gap 0 / hairline <= 0.01 never
 * infers (thickness unrecorded), loops >= 2 with a ring
 * record per loop, every ring bbox present (a missing ring
 * bbox cannot exclude its loop) and inside the merged bbox
 * when known, island inside the merged bbox when known and
 * inside exactly one ring bbox, not child-hosted (its gap
 * is to the child wall). The recorded arm additionally
 * requires plausible merged/island/ring boxes. Returns the
 * inferred host loop index or null. */
function inferredIslandHost(
  layer: PlanInputLayer,
  isl: IslandRec,
  childHosted: boolean,
  mergedBb: Bbox | null,
): number | null {
  if (childHosted || isl.loop_index !== undefined) return null;
  const gap = isl.wall_gap_mm;
  const recorded = typeof gap === "number" && Number.isFinite(gap) && gap >= 0;
  if (recorded && gap <= 0.01) return null;
  const e = layer.est;
  const rings = e.loop_rings;
  const loops = e.loop_count;
  if (!plausibleLoopCount(loops) || loops < 2 ||
      rings === undefined || rings.length !== loops) return null;
  const lb = e.bbox_mm;
  const ib = isl.bbox_mm;
  if (recorded) {
    if (!plausibleRecordBox(lb) || !plausibleRecordBox(ib)) return null;
  } else if (!validBox(ib)) return null;
  const inside = (
    inner: [number, number, number, number],
    outer: [number, number, number, number],
  ) =>
    inner[0] >= outer[0] - 0.002 && inner[1] >= outer[1] - 0.002 &&
    inner[2] <= outer[2] + 0.002 && inner[3] <= outer[3] + 0.002;
  if (mergedBb !== null && !inside(ib, mergedBb)) return null;
  if (recorded && !inside(ib, lb as Bbox)) return null;
  let host = -1;
  for (let i = 0; i < rings.length; i++) {
    const rb = rings[i]!.bbox_mm;
    if (recorded) {
      if (!plausibleRecordBox(rb) || !inside(rb, lb as Bbox)) return null;
    } else if (!validBox(rb) || (mergedBb !== null && !inside(rb, mergedBb))) {
      return null;
    }
    if (inside(ib, rb)) {
      if (host >= 0) return null; // ambiguous: two candidate hosts
      host = i;
    }
  }
  if (host < 0) return null;
  const rb = rings[host]!.bbox_mm!;
  const bboxGap = Math.min(
    ib[0] - rb[0], rb[2] - ib[2], ib[1] - rb[1], rb[3] - ib[3],
  );
  if (recorded && gap > bboxGap + 0.002) return null;
  return host;
}

/** A finish pass removes only the thin wall allowance left by
 * the rough pass: it is a profile-like cut around the pocket
 * perimeter (plus the corner crescents the rough tool could
 * not reach), not an area clear — so it is priced like a
 * profile, not a pocket. As generated it is one helical
 * descent over the full contour plus one planar revolution at
 * the bottom (two contour traversals, not one per stepdown
 * as the old formula charged), entered from clearance once
 * per loop. A pocket island's finish contour (the island loop
 * offset outward by the tool radius, flown helical + flat and
 * re-entered from clearance like the wall contour) is priced
 * per island record — perimeter_mm / loop_count exclude
 * islands, so without this term the island contour priced at
 * zero (estfinish §4.2, v426estfinishisland: circle island
 * pocket flown 18.694 s vs est 12.196 s). A child pocket
 * nested inside an island is likewise a second outer loop in
 * the parent layer (its outline merges with no est, so
 * perimeter_mm / loop_count exclude it too) and its wall
 * contour is priced per child-outer record the same way
 * (estfinishisland §4.1, v426childouterprice: circle child
 * pocket flown 25.884 s vs est 22.041 s).
 *
 * Clipped by an island (estfinishisland §4.2,
 * v426finishclipprice): when the wall-island gap is under
 * dia - 0.01 the generator's outermost finish ring clips and
 * the loop is skipped whole — wall AND island contours,
 * recorded finish_clipped_by_island, no moves at all — so a
 * provably clipped single loop prices 0, approach/retract
 * terms included. The stored fields prove the clip only via
 * the bbox side gap: the true wall-island gap never exceeds
 * it (the ray from the island's extreme point toward its bbox
 * side exits the pocket within the side gap), so a side gap
 * under dia - 0.01 proves the UNIFORM ring clips. It does not
 * alone prove the finish flies nothing (battery §5): with a
 * deeper neighbour — a deeper pocket or a through profile of
 * the same part — the F13 step overcut rides the shared wall
 * instead of offsetting toolR inside it, the ring-island gap
 * becomes the wall-island gap, and the finish flies (rect gap
 * 5 + deeper pocket on the island-side wall: 34 moves, flown
 * nominal 23.422 s). The zero is therefore guarded by the
 * sibling layers: it fires only when the sibling set is known
 * and no qualifying deeper/profile sibling can put a step edge
 * on the proving side (touching that side of the layer bbox,
 * or reaching within a diameter of the proving island — the
 * annular/notch forms; a sibling with no bbox, e.g. classify's
 * THROUGH_CUT, cannot be ruled out). Unknown siblings price
 * as today, never assumed none. The guard is an over-approx:
 * a guarded finish that still clips over-prices (battery
 * §4.5), it never zeroes a flown one on the guarded forms.
 *
 * Through-cut form (vanishislandcompose §4.2,
 * v426throughcutclipvanish decision record): the clip proof
 * above stays pocket-only — no through-cut clip return. A
 * through-cut vanishing loop beside a clip-proven loop
 * prices the clip loop + island whole on the fallthrough
 * (G form 14.975389 = clean 2.772566 + clip-alone 12.202823,
 * pocket clip-alone 0; the vanishing loop and its island
 * already drop there). No producer can feed the proof:
 * classify's THROUGH_CUT est carries no islands, no
 * island_count, no bbox_mm, and loop_rings without bbox_mm,
 * so widening the gate would be dead on classifier records
 * (the classifier-shaped G prices the same 14.975389;
 * stored census 5 THROUGH_CUT layers, 0 islands). No flown
 * clip to mirror either: the clip skip is buildPocket
 * finish behaviour — buildProfile has no island handling
 * and no clip skip, a through annulus's wires each fly
 * their offset contour, so zeroing would under-price a
 * flown contour if a profile finish is ever priced here;
 * and the planner calls estFinish only for pocket finishes
 * today. The fallthrough price is the bound (over-price at
 * most the clip loop + island contours and entries, never
 * a false zero), pinned in
 * est_finish_through_cut_clip_vanish.test.ts. Revisit only
 * if classify emits islands on THROUGH_CUT and buildProfile
 * gains an island clip skip — then this proof transfers
 * whole.
 *
 * Per-loop attribution (v426loopislandattr): the classifier
 * now emits islands[].loop_index (into loop_rings, which
 * carries bbox_mm on island loops) and the true
 * wall_gap_mm (v426notchgap). An island proves ITS loop
 * clipped via the bbox side gap against its loop bbox or
 * via wall_gap_mm under dia - 0.01 (the reentrant wall the
 * bbox proof cannot see), each under the same step-edge
 * guard — the wall_gap proof's guard is the reaching test
 * alone unless the record carries the proving face
 * (islands[].wall_gap_face_mm, v426wallgapface: the outer
 * line segment attaining the gap), in which case only a
 * qualifying sibling whose bbox comes within step
 * tolerance of that segment can be sharing it and guards
 * the zero; a sibling reaching within a diameter of the
 * island on another wall cannot rescue the channel and no
 * longer prices (wallgapphantom §4.1). With the attaining
 * interval too (islands[].wall_gap_clip_mm,
 * v426facesharingexact: the contiguous island-boundary
 * interval attaining the gap along the face, plus the
 * face-end ring trims per toolR), even a face-sharing
 * sibling cannot rescue when attaining island lies past
 * the shared interval shortened by toolR at each end
 * (step_overcutOffsets) — the uniform ring tail there
 * still clips (L-notch attaining t 0..30, shortened step
 * t 3.175..40.825, flown 0; the shorter island attaining
 * t 6..30 inside the shortened interval flies 46 and
 * prices). The attaining corner also clips at the
 * step-transition corner within sqrt((t*-a)^2 +
 * (g-toolR)^2) < toolR - 0.01. Unknown / no-bbox siblings
 * get the maximal shortened interval [toolR, faceLen -
 * toolR], so the interval proof fires without a known
 * sibling set; without the interval, unknown siblings
 * price as today (the face guard alone zeroed them — a
 * false zero on the rescued short island). With the
 * proving arc too (islands[].wall_gap_arc_mm,
 * v426arcsweepextent: [cx, cy, r, a0Deg, sweepDeg] for an
 * arc/circle proving wall, whose face is the tangent
 * segment at the proving point), a sibling covering only
 * the proving point cannot rescue either: arcs overcut
 * whole-or-never (stepOvercutOffsets), so a run of arc
 * outside every qualifying sibling bbox cannot lie on a
 * deeper boundary, the arc never overcuts, and the
 * uniform ring clips (east strip / sector at R15/R30
 * flown 0; annular whole-arc R15 flies 10 and prices).
 * A sibling covering the whole arc prices whatever the
 * radius — R22+ annular 5-degree chords sag past the
 * 0.02 boundary tolerance and fly 0, but a fine-poly
 * annular sibling flies 10 with the identical bbox, so
 * chord-sagitta no-fire is not provable from stored
 * fields. Unknown / no-bbox siblings price as today
 * here: an unseen sibling could share the whole arc.
 * false zero on the rescued short island).
 * Second channel (v426secondchannelrecord,
 * stepcornerchannel §4.1/§4.2/§4.5): wall_gap2_* records
 * the narrowest non-proving, non-collinear face with its
 * attaining interval, and the same channel proof runs on
 * it — a second sub-dia channel clips while a sibling step
 * edge rescues the proving channel (partial-share south
 * sibling at gaps 6/6 flies 0 vs full-share 38, identical
 * first record; non-rect notch west channel flies 0 vs
 * legit west-gap-10 twin 48, identical first record). The
 * rect both-sibling corner needed no second record when
 * classifier-shaped (the first face's transition corner
 * encodes the second gap: 4.5+5.5 est 0, 6/6 priced/flies
 * 38); the second record separates the forms where the
 * first attaining interval sits far from every transition.
 * Hairline / inconsistent / collinear-duplicate second
 * values prove nothing; absent fields price as today.
 * Exception (wallgapphantom §4.3, v426wallgapsubr):
 * 0.01 < wall_gap_mm < toolR - 0.01 needs no guard and no
 * known siblings — the k=0 ring's wall offset d is in
 * [0, toolR] on every segment (uniform toolR; F13 step
 * min(toolR, overcutDepth)), so at the closest wall/island
 * pair the ring point is |d - g| from the island and
 * |d - g| < toolR - 0.01 for every d in that band: even a
 * step ring riding the wall clips (gap 2 + deeper neighbour
 * flies 0; boundary gap toolR - 0.01 + deeper flies). At
 * g <= 0.01 the proof breaks — a hairline island (gap +
 * thickness < 0.01) escapes the uniform ring — so the low
 * end stays guarded, and the bbox arm stays guarded at
 * every gap (a bbox gap only bounds the true gap above,
 * so it cannot prove true > 0.01). A profile strictly
 * containing the MERGED bbox is the part outline, exempt;
 * containing only the clipped loop is not. Subtraction
 * fires only on complete,
 * consistent attribution (loop_rings per loop, perim/shrink
 * sums matching the merged est, every island attributed):
 * the clipped loops and their islands price zero, the
 * remaining loops, islands, and child outers price per
 * contour with entered terms recomputed. Absent or
 * incomplete attribution prices exactly as today.
 *
 * Vanishing-loop islands (helicalvanishfinish §4.2,
 * v426islandvanishloopattr): the generator flies an island
 * finish contour only inside a flown outer — a loop with no
 * k=0 ring at the wall offset is continued past before its
 * island contours, clip or vanish alike. An island attributed
 * to a collapse-proven vanishing loop (loop_rings collapse_mm
 * in [0, toolR], not filled — a ledge notch fills and the
 * ring forms, the pocketCuttingRings exception) therefore
 * prices no contour and no entry, on complete, consistent
 * attribution only (perim/shrink sums matching the merged est,
 * island_count matching, every island attributed; a single
 * loop attributes implicitly). The same holds for an island
 * whose geometric child host vanishes (child collapse_mm in
 * [0, toolR], not filled — its contour already drops). The
 * vanishing loop's own flat/entry is the adjacent vanishing-
 * finish form; this drops only the island, composing with
 * both it and the clip subtraction above. Absent/incomplete/
 * inconsistent/hostile records price as today.
 *
 * Hairline islands (wallgapsubr §4.1, v426hairlinisland):
 * the clip premise is not monotone at the low end. The ring
 * sits toolR from the wall and clips only within toolR - 0.01
 * of the island, so an island with gap + thickness < 0.01
 * lies inside that clearance band and the finish flies
 * (sliver gap 0.004 / thickness 0.001: 26 moves; notch L
 * strip wall_gap 0.004 with bbox top gap 5: 36 moves) — the
 * guarded zero was a false zero there. Island thickness is
 * not recorded, so the proof carries a measured bound
 * instead: a recorded wall_gap_mm <= 0.01, or any bbox side
 * gap <= 0.01, proves nothing and that island prices as
 * today (per island — a second proving island still zeroes
 * the loop), except beside a validated curved proving-wall
 * reach witness (islands[].curved_reach_witness_mm,
 * v426curvedprovingwall: recorded gap in [0.001, 0.01] at
 * an arc/circle/poly wall, island-region point at radial /
 * edge reach >= 0.01 local to the tangent face — not a
 * hairline, clips at every step offset, no sibling guard;
 * recorded gap 0 never proves, exact circle tangency
 * flies). A bbox gap in the band alone cannot prove the
 * true gap > 0.01 (the notch L strip), so the recorded
 * wall_gap_mm blocks the bbox arm too; absent wall_gap_mm
 * with a bbox gap in the band still zeroes, as the
 * classifier always emits the field and that form is
 * old/hand stored only. The thickness field now exists
 * (v426islandthicknessfield): islands[].wall_reach_mm, the
 * farthest island-region point's distance to the wall.
 * Reach < 0.01 is a proven hairline and blocks every proof
 * for that island (closing the absent-wall_gap reentrant
 * form when the field is present); reach >= 0.01 is proven
 * thick and the guarded proof stands at gap <= 0.01 (the
 * thick touching over-price closes; the proof stays
 * sibling-guarded — a step ring cannot rescue a thick
 * island, measured, but the reach point's proving face is
 * not recorded, so the guard is the conservative form).
 * Absent/bogus reach keeps the bound above. The planner's
 * finish-selection refusal and the min_width fold read the
 * same field: a proven hairline finish is admitted and its
 * gap does not fold.
 *
 * Reach witness (islandthicknessfield §4.1,
 * v426reachfaceproof): islands[].reach_witness_mm records
 * an island-region point P at distance >= 0.01 from the
 * outer wall line segment F nearest it. Beside a recorded
 * gap g <= 0.01 (wall_gap_mm or a bbox side gap) that
 * proves the clip for EVERY step-ring offset d in
 * [0, toolR] on every wall segment, so neither the sibling
 * guard nor a known sibling set is needed — the thick
 * touching island + deeper east/west sibling flies 0
 * clipped and prices 0, where the guarded proof over-priced
 * 23.269. Cases on F's offset: within toolR - 0.01 of P's
 * reach, the ring clips at P (P's projection is recorded
 * inside F); farther toward the wall, P lies deep inside
 * the ring while the gap point lies outside it — or clips
 * directly at its own wall — and the connected island
 * crosses the ring; farther outward than the reach by
 * toolR - 0.01 is impossible at reach >= 0.01 with
 * d <= toolR. Validation bounds the bogus forms: P inside
 * the island bbox, F non-degenerate with endpoints inside
 * the loop bbox, P's projection inside F, reach >= 0.01, a
 * bogus wall_gap_mm above the bbox gap earns nothing, and
 * a recorded hairline wall_reach_mm (< 0.01,
 * v426islandthicknessfield) contradicts the witness and
 * wins. Anything else is no signal and the hairline bound
 * prices as today; a witness inside the validation bounds
 * is trusted as emitted, the wall_gap trust model.
 *
 * Child loops (childouterprice §4.1, v426childclipprice):
 * with child_outers present and no complete loop_rings
 * attribution, the clip is per loop, not whole entry — the
 * generator skips each clipped loop and ITS islands and
 * flies the rest (child clipped by its island: parent +
 * island flown 46.896 s, base est 65.806; parent clipped,
 * child clean: child flown 9.941, base 56.838). Islands
 * attribute to the smallest loop bbox containing them,
 * each loop's clip proves by the bbox side gap against its
 * own bbox or by wall_gap_mm at a reentrant host wall
 * (v426childreentrant: child L-notch wall_gap 6 / bbox gaps
 * 10+ flies parent + island 46.896 s, bbox-only est 67.802;
 * parent L-notch wall_gap 6 beside a clean child flies the
 * child only 3.297 s, bbox-only est 31.895), each under the
 * same step-edge guard as the forms above — proving-side
 * touch for the bbox proof, reaching-only for the wall_gap
 * proof, narrowed to the proving face when the record
 * carries one (v426wallgapface) and unguarded in the
 * sub-toolR band (v426wallgapsubr); the face / sub-toolR /
 * bogus-face / invalid-child compositions on the child
 * host are pinned in est_finish_child_wall_gap.test.ts
 * (v426childwallgapread census: no production delta owed),
 * and the bogus-overstated wall_gap / attaining-interval /
 * invalid-host re-attribution / stored-record round-trip
 * compositions in est_finish_reentrant_child_wall.test.ts
 * (v426reentrantchildwall census: premise already closed
 * by v426childreentrant, no production delta owed).
 * A clipped loop prices neither its wall contour
 * nor its attributed islands; unattributed islands price
 * as today. Attribution is per child (v426childattrib,
 * childclipprice §4.4): a child whose bbox is invalid,
 * outside the layer bbox, or layer-sized is simply not a
 * host — it prices as today, and it no longer shields a
 * provably clipped valid child (phantom 18.910 on the
 * rects above beside an invalid second child: base
 * 75.747, per-child 56.838) or a clipped parent (56.838
 * beside an invalid child, per-child 9.941).
 *
 * Level-ceil audit (passeseps §4.2, v426levelceilaudit): no
 * depth/stepdown level count here — stepdown is never read,
 * depth enters only continuously (helical hypot, rapids),
 * mirroring buildFinish's one helical + flat descent per
 * contour (zLevels is rough/facing/profile-rough only). If a
 * level count is ever added it must go through passes()/
 * ceilEps in lockstep with zLevels; pinned in
 * est_level_ceil_audit.test.ts.
 *
 * merged layers engage too (childclipprice §4.2,
 * v426childmultiloop: loop A outer 100 / island 70 / child
 * 50 clipped by island2 + disjoint loop B 60x60 flies 41
 * moves, nominal 62.167, base est 81.077 — phantom 18.910):
 * the child record carries its own bbox/perimeter, so a
 * clipped child subtracts without splitting the merged
 * parent contour, which prices as today. A parent-host
 * island proving a clip against the merged bbox subtracts
 * nothing there — which parent loop clipped and its
 * perimeter share are unknown without loop_rings, and
 * zeroing the merged contour would under-price the flown
 * sibling loops.
 *
 *
 * Own deeper layer (childclipprice §4.3,
 * v426childdeeperguard): the host loop's own deeper layer
 * — a deeper pocket with the loop's exact outline, the
 * classifier-shaped sibling for a stepped pocket — is
 * exempt from the step-edge guard. The overcut fires only
 * where the loop's outward normal marches into a deeper
 * region; a same-outline region lies inside the loop, the
 * march exits it at once, and the ring still clips (child
 * clipped + own deeper: generator 30 moves + clip skip,
 * flown 46.896, base est 65.806). Identity is by stored
 * fields: bbox equal to the host loop bbox, loop_count 1,
 * perimeter_mm and shrink matching the host loop's (child
 * record / parent est / attributed ring). Bbox equality
 * alone does not exempt — an equal-bbox multi-loop
 * sibling (merged bbox coincidence, one loop a notch strip
 * sharing a reentrant wall) can rescue, so
 * identity-incomplete siblings guard as today. Merged
 * form (v426deepermergedguard): own deeper merged with
 * another pocket at the same depth exempts by per-loop
 * identity — complete consistent loop_rings, every ring
 * bbox present and unioning to the sibling bbox, exactly
 * one ring the host loop, every other ring non-rescuing
 * under the guard's bbox geometry (merged own/disjoint
 * flies 30 + clip skip, 46.896; base est 65.806). A ring
 * without bbox (islandless loop — ring bbox is emitted
 * only on island loops) still guards.
 *
 * Absent /
 * null / short / non-array / degenerate / non-finite child
 * bboxes are the same non-host form, the reentrant
 * wall_gap proof composes per-child, and the loop_rings
 * form never reads the child bbox at all
 * (v426invalidchildperchild decision pins; bench census
 * 0 child_outers in the five stored jobs, so the form is
 * stored/hand-plan only).
 *
 * Provenance
 * guard (v426islandnotchattrib, childclipprice §4.5): an
 * island carrying loop_index 0 is the classifier's parent
 * island — in a reentrant child notch it sits inside the
 * child bbox but outside the child loop, and smallest-bbox
 * attribution subtracted the flown child + island (L form
 * est 46.896 vs full 63.946, generator 70 moves no skip).
 * It hosts on the parent only; a genuine child island
 * rides the child layer and carries no loop_index here,
 * so its subtraction stands. Wall-gap host refutation
 * (v426islandoutsidechild): wall_gap_mm is the distance to
 * the host wall and the true child-wall gap never exceeds
 * the bbox side gap, so a recorded wall_gap above that
 * bound refutes every containing child host however the
 * island is labelled — multi-loop merged (full 79.218 vs
 * base 62.168, generator 81 moves no skip), absent
 * loop_index old-stored, bogus loop_index, and absent-bbox
 * bound-proven forms all attribute to the parent (the
 * planner's childHosted proof); a wall_gap under the dia
 * then clips the parent ring instead. The host is the
 * smallest child the wall_gap does not refute. Absent or
 * consistent wall_gap with absent/bogus loop_index is
 * indistinguishable from a genuine child island and still
 * subtracts — bound is the child + island contours and
 * entries (17.050 on the L form).
 *
 * The two
 * subtractions compose (loopislandattr §4.4,
 * v426loopislandchildclip): a child-hosted island
 * (smallest valid child bbox containing it) proves only
 * its child clipped, never its loop_index parent loop —
 * beside a subtracted parent the clipped child and its
 * islands price nothing and a clean child's islands
 * stand (parent + child clipped + clean loop flies the
 * clean loop only, 15.272 s, base est 25.213; clean
 * child + island flies 31.516, base 25.213), and with
 * no parent clip the child subtraction applies on
 * multi-loop layers too, attributed or not (child
 * clipped only flies 62.167 s; base 81.077, or 27.878
 * when the child island's wall_gap_mm falsely proved
 * the parent clipped).
 *
 * beside an invalid child, per-child 9.941). Absent or
 * bogus merged bbox (loopislandchildclip §4.1,
 * v426loopislandabsentbbox): the host rule above cannot
 * validate a child against a layer bbox that is not there,
 * so the child priced beside a subtracted parent (25.213
 * vs flown 15.272), its island's wall_gap_mm could falsely
 * prove the parent clipped (27.878 vs flown 62.167), and
 * the single-loop subtraction never engaged (65.806 vs
 * 46.896). A child is instead bounded by a record that
 * must contain it — a loop_rings bbox or an island bbox
 * (the child pocket sits in island material), strictly
 * smaller than the bound, perimeter/bbox consistent
 * (perim >= 2*max(w,h) for a loop attaining its bbox) on
 * child, bound, and proving island. Invalid / outside-
 * bound / bound-sized children price as today, per child;
 * no bound record prices as today. The child-hosted island
 * proves only its child, never its loop_index loop, and a
 * clean child's islands stand (31.516, base 25.213
 * under-priced); no outline-profile exemption without the
 * merged bbox, and the single-loop parent proof is
 * wall_gap_mm only.
 *

 * Child-host completion (recordedgapinfer §4.4,
 * v426childhostattrib): a child-hosted island with a
 * recorded wall_gap_mm but no loop_index already resolves
 * to its child host above, yet beside an attributed
 * clipped loop the attributed gate still required
 * loop_index on it, so the clipped parent priced whole
 * (62.168 vs flown 15.272) and the planner refused the
 * partial finish. Absent loop_index now completes via
 * the child host proof alone — recorded gap finite and
 * consistent with the host (<= child bbox side gap +
 * 0.002; a reentrant parent island in a child notch
 * records its gap to the parent wall, above that bound,
 * and is never inferred child-hosted) and a unique
 * smallest host (ambiguous equal hosts refuse as today;
 * bogus loop_index present never completes). The island
 * then rides the child-hosted paths below unchanged;
 * attributed forms are byte-identical. */
export function estFinish(layer: PlanInputLayer, toolIn: PlanTool, st: ToolplanSettings, siblings?: PlanInputLayer[]): number {
  const tool = guardedEstTool(toolIn);
  if (tool === null) return 0;
  const rawEst = layer.est;
  layer = guardedDescriptorLayer(layer);
  const e = layer.est;
  // Zero-depth finish (v426finishzerodepth): no wall exists to
  // finish — buildPocket's zLevels is empty and the finish
  // entry flies nothing (zero-move, zero_depth skip), so price
  // nothing. Without this the helical+planar terms price the
  // flat contour twice at depth 0 (20.440 s on the 100x60
  // census rect) and seconds > 0 anchors phantom E3 travel.
  // Depth authority is depthMm, the facingphantomzero one:
  // plausible est.depth_mm, else cut_depth, else 0 — hostile
  // depth in both fields prices 0, never NaN. Positive finite
  // depth is untouched.
  if (!(depthMm(layer) > 0)) return 0;
  // Loops the clip proof below removes from the price: index
  // 0 is the parent loop, 1..n the child_outers in order;
  // clippedIslands holds the island-record indices attributed
  // to a clipped loop.
  const clippedLoops = new Set<number>();
  const clippedIslands = new Set<number>();
  // Island-record indices attributed to a vanishing loop or
  // child host (v426islandvanishloopattr, see doc): priced
  // nothing in either island-pricing path below.
  const vanishIslands = new Set<number>();
  // Step-edge rescue predicate hoisted (stack composition:
  // vanishIslands drops below gate on it too).
  type VanishBbox = [number, number, number, number];
  const mergedVanishBb: VanishBbox | null = plausibleRecordBox(e.bbox_mm)
    ? e.bbox_mm
    : null;
  const vanishRescuePossible = (
    loopBb: VanishBbox | null,
    identityPerim: number | undefined,
    identityShrink: number | undefined,
  ): boolean => {
    if (layer.operation !== "pocket") return false;
    if (siblings === undefined) return true;
    const TOL = 0.01;
    return siblings.some((other) => {
      if (other.layer === layer.layer) return false;
      if ((other.part ?? null) !== (layer.part ?? null)) return false;
      if (
        other.operation !== "profile" &&
        !(other.operation === "pocket" &&
          other.floor_z != null && layer.floor_z != null &&
          other.floor_z < layer.floor_z)
      ) return false;
      const sb = other.est?.bbox_mm;
      if (!plausibleRecordBox(sb)) return true;
      // Own deeper layer: same outline, march exits at once.
      const match = (a: number | undefined, b: number | undefined): boolean =>
        typeof a === "number" && Number.isFinite(a) && a > 0 &&
        typeof b === "number" && Number.isFinite(b) &&
        Math.abs(a - b) <= 0.002;
      if (
        other.operation === "pocket" && loopBb !== null &&
        other.est.loop_count === 1 &&
        sb.every((v, i) => Math.abs(v - loopBb[i]!) <= TOL) &&
        match(identityPerim, other.est.perimeter_mm) &&
        match(identityShrink, other.est.shrink)
      ) return false;
      // Outline profile: boundary outside the merged bbox
      // cannot touch a loop inside it.
      if (
        other.operation === "profile" && mergedVanishBb !== null &&
        sb[0] < mergedVanishBb[0] - TOL && sb[1] < mergedVanishBb[1] - TOL &&
        sb[2] > mergedVanishBb[2] + TOL && sb[3] > mergedVanishBb[3] + TOL
      ) return false;
      if (loopBb === null) return true;
      return (
        sb[0] <= loopBb[2] + TOL && loopBb[0] <= sb[2] + TOL &&
        sb[1] <= loopBb[3] + TOL && loopBb[1] <= sb[3] + TOL
      );
    });
  };
  // Vanishing child step-edge rescue (v426pocketvanishsibling,
  // vanishstepedge §4.3): a whole-arc child whose collapse
  // is at/below toolR still flies its offset-0 ring when a
  // qualifying deeper/profile sibling can share its
  // boundary — price the perim bound (flat + helical, one
  // entry) instead of dropping it. Null = drop stands.
  const childVanishBound = (
    child: NonNullable<PlanInputLayer["est"]["child_outers"]>[number],
  ): number | null => {
    if (!plausibleRecordPerim(child.perimeter_mm)) return null;
    const childBb = plausibleRecordBox(child.bbox_mm) ? child.bbox_mm : null;
    const mergedBb = plausibleRecordBox(e.bbox_mm) ? e.bbox_mm : null;
    return vanishStepRescuePossible(
      layer, siblings, childBb,
      { perim: child.perimeter_mm, shrink: child.shrink }, mergedBb,
    )
      ? child.perimeter_mm
      : null;
  };
  if (
    layer.operation === "pocket" &&
    tool.dia_mm > 0 &&
    Number.isFinite(tool.dia_mm) &&
    (e.islands?.length ?? 0) > 0
  ) {
    type Bbox = [number, number, number, number];
    const validBox = (b: unknown): b is Bbox =>
      Array.isArray(b) && b.length === 4 &&
      b.every((v) => typeof v === "number" && Number.isFinite(v)) &&
      b[2] > b[0] && b[3] > b[1];
    const mergedBb = validBox(e.bbox_mm) ? e.bbox_mm : null;
    // Qualifying step-edge siblings, mirroring the generator's
    // deeperFor: same part, a profile, or a pocket with a
    // strictly lower floor_z (both floors known). Anything
    // else cannot overcut this ring. Unknown siblings
    // (undefined) qualify nothing here — stepPossible below
    // blocks every guarded proof for them; only the
    // sub-toolR wall_gap proof fires without siblings.
    const qualifying = (siblings ?? []).filter((other) =>
      other.layer !== layer.layer &&
      (other.part ?? null) === (layer.part ?? null) &&
      (other.operation === "profile" ||
        (other.operation === "pocket" &&
          other.floor_z != null && layer.floor_z != null &&
          other.floor_z < layer.floor_z)));
    const TOL = 0.01; // bbox 3 dp rounding + shared-wall slack
    // The host loop's stored-field identity, for the
    // own-deeper-layer exemption in stepPossible below.
    type LoopIdentity = { perim?: number; shrink?: number };
    const identityMatch = (a: number | undefined, b: number | undefined): boolean =>
      typeof a === "number" && Number.isFinite(a) && a > 0 &&
      typeof b === "number" && Number.isFinite(b) &&
      Math.abs(a - b) <= 0.002; // both 3 dp rounded
    const ownDeeperLayer = (
      other: PlanInputLayer,
      sb: Bbox,
      loopBb: Bbox | null,
      identity: LoopIdentity | undefined,
    ): boolean => {
      if (other.operation !== "pocket" || loopBb === null || identity === undefined) {
        return false;
      }
      const oe = other.est;
      return (
        oe.loop_count === 1 &&
        sb.every((v, i) => Math.abs(v - loopBb[i]!) <= TOL) &&
        identityMatch(identity.perim, oe.perimeter_mm) &&
        identityMatch(identity.shrink, oe.shrink)
      );
    };
    // The guard's bbox geometry for one bbox (a whole sibling
    // or one merged ring): touching the proving side, or
    // reaching within a diameter of the island, except the
    // outline profile. See stepPossible below.
    const bboxStepPossible = (
      other: PlanInputLayer,
      sb: Bbox,
      ib: Bbox,
      loopBb: Bbox | null,
      proving: boolean[] | null,
      noOutlineExemption: boolean,
    ): boolean => {
      const overlap = (a0: number, a1: number, b0: number, b1: number) =>
        a0 <= b1 + TOL && b0 <= a1 + TOL;
      if (proving !== null && loopBb !== null) {
        const touch = [
          Math.abs(sb[2] - loopBb[0]) <= TOL || Math.abs(sb[0] - loopBb[0]) <= TOL,
          Math.abs(sb[0] - loopBb[2]) <= TOL || Math.abs(sb[2] - loopBb[2]) <= TOL,
          Math.abs(sb[3] - loopBb[1]) <= TOL || Math.abs(sb[1] - loopBb[1]) <= TOL,
          Math.abs(sb[1] - loopBb[3]) <= TOL || Math.abs(sb[3] - loopBb[3]) <= TOL,
        ];
        const sideOverlap = [
          overlap(sb[1], sb[3], loopBb[1], loopBb[3]),
          overlap(sb[1], sb[3], loopBb[1], loopBb[3]),
          overlap(sb[0], sb[2], loopBb[0], loopBb[2]),
          overlap(sb[0], sb[2], loopBb[0], loopBb[2]),
        ];
        if (proving.some((pr, i) => pr && touch[i] && sideOverlap[i])) return true;
      }
      const dia = tool.dia_mm;
      const reachesIsland =
        overlap(sb[0], sb[2], ib[0] - dia, ib[2] + dia) &&
        overlap(sb[1], sb[3], ib[1] - dia, ib[3] + dia);
      if (!reachesIsland) return false;
      const outlineBb = noOutlineExemption ? null
        : mergedBb ?? (loopCount(layer) === 1 ? loopBb : null);
      const outlineProfile =
        other.operation === "profile" && outlineBb !== null &&
        sb[0] < outlineBb[0] - TOL && sb[1] < outlineBb[1] - TOL &&
        sb[2] > outlineBb[2] + TOL && sb[3] > outlineBb[3] + TOL;
      return !outlineProfile;
    };
    // Merged own deeper (childdeeperguard §4.1,
    // v426deepermergedguard): the host's own deeper loop
    // merged with another pocket at the same depth — the
    // sibling bbox/perimeter/shrink are union/sums, so the
    // single-loop identity above cannot see it and the guard
    // priced the phantom (child clipped + merged own/
    // disjoint deeper: generator 30 moves + clip skip, flown
    // 46.896, base est 65.806). Per-loop identity instead:
    // loop_rings complete and consistent (pocketLoopRings),
    // every ring bbox present and unioning to the sibling
    // bbox, exactly one ring the host loop by identity, and
    // every other ring non-rescuing under bboxStepPossible.
    // Island/child sub-loop bboxes must lie inside a ring
    // bbox (their boundaries are then bounded by that ring's
    // geometry; an escaping record is not classifier-shaped
    // and guards). Ring bbox is emitted only on island loops
    // today, so a merged sibling whose other loop is
    // islandless still guards — safe over-price.
    const mergedOwnDeeper = (
      other: PlanInputLayer,
      sb: Bbox,
      ib: Bbox,
      loopBb: Bbox | null,
      proving: boolean[] | null,
      identity: LoopIdentity | undefined,
      noOutlineExemption: boolean,
    ): boolean => {
      if (other.operation !== "pocket" || loopBb === null || identity === undefined) {
        return false;
      }
      const oe = other.est;
      const n = oe.loop_count;
      if (typeof n !== "number" || !Number.isInteger(n) || n <= 1) return false;
      const rings = pocketLoopRings(other, n);
      if (rings === null) return false;
      const ringBbs: Bbox[] = [];
      for (const r of rings) {
        if (!validBox(r.bbox_mm)) return false;
        ringBbs.push(r.bbox_mm);
      }
      const union: Bbox = [
        Math.min(...ringBbs.map((b) => b[0])),
        Math.min(...ringBbs.map((b) => b[1])),
        Math.max(...ringBbs.map((b) => b[2])),
        Math.max(...ringBbs.map((b) => b[3])),
      ];
      if (!union.every((v, i) => Math.abs(v - sb[i]!) <= TOL)) return false;
      let own = 0;
      for (let i = 0; i < rings.length; i++) {
        const r = rings[i]!;
        const rb = ringBbs[i]!;
        if (
          rb.every((v, j) => Math.abs(v - loopBb[j]!) <= TOL) &&
          identityMatch(identity.perim, r.perim_mm) &&
          identityMatch(identity.shrink, r.shrink)
        ) {
          own++;
        } else if (bboxStepPossible(other, rb, ib, loopBb, proving, noOutlineExemption)) {
          return false;
        }
      }
      if (own !== 1) return false;
      const insideRing = (b: unknown): boolean =>
        validBox(b) && ringBbs.some((rb) =>
          b[0] >= rb[0] - 0.002 && b[1] >= rb[1] - 0.002 &&
          b[2] <= rb[2] + 0.002 && b[3] <= rb[3] + 0.002);
      if (oe.island_count !== undefined &&
          oe.island_count !== (oe.islands?.length ?? 0)) return false;
      for (const isl of oe.islands ?? []) {
        if (!insideRing(isl.bbox_mm)) return false;
      }
      for (const child of oe.child_outers ?? []) {
        if (!insideRing(child.bbox_mm)) return false;
      }
      return true;
    };
    // Can this sibling put a step edge where it rescues the
    // proving island? Over-approx, safe direction only:
    // no bbox proves nothing (classify's THROUGH_CUT carries
    // none); touching the proving side of the loop bbox
    // (bbox proof only — the wall_gap proof has no proving
    // side, and a step edge away from the island does not
    // rescue the ring); or reaching within a diameter of
    // the island (annular deeper pocket, notch wall) —
    // except a profile bbox strictly containing the merged
    // layer, which is the part outline (PROFILE_THRU), not
    // a step edge at the island. Containing only the
    // clipped loop does not exempt: that profile loop can
    // share the island-side wall.
    const stepPossible = (
      ib: Bbox,
      loopBb: Bbox | null,
      proving: boolean[] | null,
      identity?: LoopIdentity,
      noOutlineExemption = false,
    ): boolean => siblings === undefined || qualifying.some((other) => {
      const sb = other.est.bbox_mm;
      if (!validBox(sb)) return true;
      // The host loop's own deeper layer cannot rescue the
      // ring (see doc): exempt, whatever side it touches —
      // single-loop by identity, or merged with another
      // pocket by per-loop identity.
      if (ownDeeperLayer(other, sb, loopBb, identity)) return false;
      if (mergedOwnDeeper(other, sb, ib, loopBb, proving, identity, noOutlineExemption)) {
        return false;
      }
      return bboxStepPossible(other, sb, ib, loopBb, proving, noOutlineExemption);
    });
    // Proving-face guard (v426wallgapface): when the record
    // carries the outer line segment attaining wall_gap_mm,
    // a step edge can rescue that channel only by sharing
    // the segment — step_overcutOffsets fires on outer-loop
    // segments lying on a deeper region's boundary (within
    // its 0.02 mm boundary tolerance), and a shared portion
    // lies inside the sibling's bbox. So the guard narrows
    // from reaching-within-a-diameter to the sibling bbox
    // coming within step tolerance of the face segment: a
    // qualifying sibling east/south/west of the island, its
    // step edge on another wall, no longer prices the
    // phantom (wallgapphantom §4.1). A face-touching sibling
    // still prices: it rescues the shorter-island form (46
    // moves flown) even though the notch-quadrant form still
    // clips, and the face alone cannot distinguish them.
    // No bbox still proves nothing; the outline-profile
    // exemption is the stepPossible one.
    type Face = [number, number, number, number];
    // Interval (mm along the face from its first endpoint)
    // of the face segment clipped to a bbox expanded by
    // `expand` (Liang-Barsky); null when it misses.
    const segClipInterval = (
      face: Face, box: Bbox, expand: number,
    ): [number, number] | null => {
      const dx = face[2] - face[0];
      const dy = face[3] - face[1];
      let t0 = 0;
      let t1 = 1;
      const clip = (p: number, q: number): boolean => {
        if (p === 0) return q >= 0;
        const r = q / p;
        if (p < 0) {
          if (r > t1) return false;
          if (r > t0) t0 = r;
        } else {
          if (r < t0) return false;
          if (r < t1) t1 = r;
        }
        return true;
      };
      const ok =
        clip(-dx, face[0] - (box[0] - expand)) &&
        clip(dx, box[2] + expand - face[0]) &&
        clip(-dy, face[1] - (box[1] - expand)) &&
        clip(dy, box[3] + expand - face[1]);
      if (!ok || t1 < t0) return null;
      const len = Math.hypot(dx, dy);
      return [t0 * len, t1 * len];
    };
    const segClipLen = (face: Face, box: Bbox, expand: number): number => {
      const iv = segClipInterval(face, box, expand);
      return iv === null ? 0 : iv[1] - iv[0];
    };
    const stepPossibleOnFace = (
      face: Face, loopBb: Bbox | null, noOutlineExemption = false,
    ): boolean =>
      siblings === undefined || qualifying.some((other) => {
        const sb = other.est.bbox_mm;
        if (!validBox(sb)) return true;
        const outlineBb = noOutlineExemption ? null
          : mergedBb ?? (loopCount(layer) === 1 ? loopBb : null);
        const outlineProfile =
          other.operation === "profile" && outlineBb !== null &&
          sb[0] < outlineBb[0] - TOL && sb[1] < outlineBb[1] - TOL &&
          sb[2] > outlineBb[2] + TOL && sb[3] > outlineBb[3] + TOL;
        if (outlineProfile) return false;
        // 0.02 step boundary tolerance + 3 dp rounding slack.
        return segClipLen(face, sb, 0.021) > 0.001;
      });
    // A usable proving face: finite, non-degenerate, on this
    // loop's boundary (endpoints inside the loop bbox when
    // known), at the recorded gap from the island bbox (the
    // bbox distance never exceeds the true gap, so a face
    // farther than wall_gap_mm + slack cannot be attaining
    // it), and not crossing the island bbox while the gap
    // is positive. Anything else is stale/hand-written
    // nonsense and falls back to the reaching guard.
    const validFace = (
      face: unknown,
      ib: Bbox,
      loopBb: Bbox | null,
      wallGap: number,
    ): face is Face => {
      if (
        !Array.isArray(face) || face.length !== 4 ||
        !face.every((v) => typeof v === "number" && Number.isFinite(v))
      ) return false;
      const f = face as Face;
      if (Math.hypot(f[2] - f[0], f[3] - f[1]) <= 0.001) return false;
      if (loopBb !== null) {
        for (const [x, y] of [[f[0], f[1]], [f[2], f[3]]] as const) {
          if (
            x < loopBb[0] - TOL || x > loopBb[2] + TOL ||
            y < loopBb[1] - TOL || y > loopBb[3] + TOL
          ) return false;
        }
      }
      if (wallGap > TOL && segClipLen(f, ib, 0) > TOL) return false;
      if (segClipLen(f, ib, 0) > 0) return true;
      const ptSeg = (px: number, py: number): number => {
        const dx = f[2] - f[0];
        const dy = f[3] - f[1];
        const t = Math.max(0, Math.min(1,
          ((px - f[0]) * dx + (py - f[1]) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(px - (f[0] + t * dx), py - (f[1] + t * dy));
      };
      const ptBox = (px: number, py: number): number =>
        Math.hypot(
          Math.max(ib[0] - px, 0, px - ib[2]),
          Math.max(ib[1] - py, 0, py - ib[3]),
        );
      const dist = Math.min(
        ptSeg(ib[0], ib[1]), ptSeg(ib[2], ib[1]),
        ptSeg(ib[0], ib[3]), ptSeg(ib[2], ib[3]),
        ptBox(f[0], f[1]), ptBox(f[2], f[3]),
      );
      return dist <= wallGap + TOL;
    };
    // Attaining-interval proof (v426facesharingexact): the
    // step ring rides the face only on each shared interval
    // shortened by toolR at each end (step_overcutOffsets;
    // a shared portion lies inside the sibling bbox, within
    // its 0.02 boundary tolerance). The maximal step
    // intervals are therefore the bbox-clipped face
    // intervals merged and shrunk by toolR (+ 0.05 for the
    // generator's shared-boundary bisection), or the whole
    // face shrunk the same way when siblings are unknown /
    // a qualifying sibling has no bbox. Attaining island
    // (wall_gap_clip_mm t0..t1) at a usable ring position —
    // inside the face-end trims — outside every maximal
    // step interval meets the uniform ring tail at distance
    // |g - toolR| < toolR - 0.01 and clips; an attaining
    // endpoint within that distance of a step-transition
    // corner clips there too. Two residual arms
    // (v426stepextentfield, facesharingexact §4.1-4.2):
    // the corner's worst case is tighter than the 0.06
    // margin — the generator bisects the shared bound to
    // sampleSpacing/64 (<= 0.016) and the bound cannot
    // precede the face start, so the transition corner
    // sits at t >= max(toolR, sharedLo + toolR - 0.016)
    // (mirrored at the far end); and a sibling whose bbox
    // reaches only E past the face bounds the marched step
    // extent by E + 0.02 (step_overcut boundary tolerance),
    // so E + 0.035 < dia - g leaves the step ring itself
    // clipping at any attaining point no deeper-bbox
    // sibling covers, 0.005 for stored rounding (strip
    // E <= 0.33 clips, E >= 0.34
    // flies at g 6 / dia 6.35; a non-rectangular shallow
    // sibling with a deep bbox still prices). Anything
    // inconsistent (bogus interval / trims, gap inside
    // the 0.02 margin bands) proves nothing and falls
    // back to the face guard.
    const intervalProvesClip = (
      face: Face,
      clip: unknown,
      wallGap: number,
      loopBb: Bbox | null,
      ib: Bbox,
    ): boolean => {
      const toolR = tool.dia_mm / 2;
      if (!(wallGap > 0.02 && wallGap < tool.dia_mm - 0.02)) return false;
      if (
        !Array.isArray(clip) || clip.length !== 4 ||
        !clip.every((v) => typeof v === "number" && Number.isFinite(v))
      ) return false;
      const [t0, t1, trim0, trim1] = clip as [number, number, number, number];
      const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
      if (
        t0 > t1 || t0 < -0.002 || t1 > faceLen + 0.002 ||
        trim0 < -0.001 || trim1 < -0.001
      ) return false;
      const outlineBb = mergedBb ?? ((e.loop_count ?? 1) === 1 ? loopBb : null);
      const isOutline = (other: PlanInputLayer): boolean => {
        const sb = other.est.bbox_mm;
        return other.operation === "profile" && validBox(sb) &&
          outlineBb !== null &&
          sb[0] < outlineBb[0] - TOL && sb[1] < outlineBb[1] - TOL &&
          sb[2] > outlineBb[2] + TOL && sb[3] > outlineBb[3] + TOL;
      };
      let shared: [number, number][];
      if (siblings === undefined ||
          qualifying.some((o) => !validBox(o.est.bbox_mm))) {
        shared = [[0, faceLen]];
      } else {
        shared = [];
        for (const other of qualifying) {
          if (isOutline(other)) continue;
          const iv = segClipInterval(face, other.est.bbox_mm as Bbox, 0.021);
          if (iv !== null) shared.push(iv);
        }
        shared.sort((a, b) => a[0] - b[0]);
        const merged: [number, number][] = [];
        for (const iv of shared) {
          const last = merged[merged.length - 1];
          if (last && iv[0] <= last[1] + 0.1) last[1] = Math.max(last[1], iv[1]);
          else merged.push([...iv]);
        }
        shared = merged;
      }
      const step: [number, number][] = [];
      for (const [a, b] of shared) {
        const lo = a + toolR + 0.05;
        const hi = b - toolR - 0.05;
        if (hi >= lo) step.push([lo, hi]);
      }
      const ringLo = Math.max(0, trim0) * toolR;
      const ringHi = faceLen - Math.max(0, trim1) * toolR;
      const u0 = Math.max(t0, ringLo) + 0.01;
      const u1 = Math.min(t1, ringHi) - 0.01;
      if (u0 <= u1) {
        let cursor = u0;
        for (const [a, b] of step) {
          if (a - 0.05 > cursor) return true;
          cursor = Math.max(cursor, b + 0.05);
          if (cursor > u1) break;
        }
        if (cursor <= u1) return true;
      }
      // Step-transition corners: ring points at (a, toolR)
      // and (b, toolR) in face coordinates; the attaining
      // endpoints sit at (t0, wallGap) / (t1, wallGap).
      for (const [a, b] of step) {
        for (const corner of [a, b]) {
          if (corner < ringLo - 0.01 || corner > ringHi + 0.01) continue;
          for (const tStar of [t0, t1]) {
            const d = Math.hypot(tStar - corner, wallGap - toolR);
            if (d < toolR - 0.01 - 0.06) return true;
          }
        }
      }
      // Tightened corner bound (v426stepextentfield): the
      // actual transition corner is the bisected shared
      // bound + toolR; the bound lies within 0.016 of the
      // true crossing (5 bisection rounds over <= 1 mm
      // sample spacing), the crossing inside the
      // bbox-clipped interval, and the bound inside the
      // face segment. Worst-case distance adds the stored
      // rounding (gap rounded down, attaining interval
      // rounded inward, face 3 dp). x39.45 (t0 4.55) proves
      // here; x39.4 at the flown boundary does not — the
      // 3 dp record cannot distinguish it from a flying
      // true-gap-6.0009 form.
      const dyAbs = Math.abs(wallGap - toolR) + 0.003;
      for (const [lo, hi] of shared) {
        const sMin = Math.max(toolR, lo + toolR - 0.016);
        const sMax = Math.min(faceLen - toolR, hi - toolR + 0.016);
        for (const tStar of [t0, t1]) {
          if (
            sMin >= ringLo - 0.01 && sMin <= ringHi + 0.01 &&
            tStar >= sMin &&
            Math.hypot(tStar - sMin + 0.002, dyAbs) < toolR - 0.01
          ) return true;
          if (
            sMax >= ringLo - 0.01 && sMax <= ringHi + 0.01 &&
            tStar <= sMax &&
            Math.hypot(sMax - tStar + 0.002, dyAbs) < toolR - 0.01
          ) return true;
        }
      }
      // Shallow step extent (v426stepextentfield): at a
      // usable attaining point t the ring offset d obeys
      // d >= toolR - E(t) - 0.02, where E(t) is the largest
      // bbox extent past the face among qualifying siblings
      // whose bbox covers t (the marched extent cannot
      // exceed the bbox support extent + the 0.02 boundary
      // tolerance; no covering sibling means the uniform
      // tail, d = toolR). E(t) + 0.035 < dia - g (0.005
      // stored-rounding slack) then puts
      // the ring point at distance g - d < toolR - 0.01
      // from the attaining island point. Unknown / no-bbox
      // siblings bound nothing and price as today.
      if (
        siblings !== undefined && wallGap >= toolR - 0.01 &&
        u0 <= u1 && !qualifying.some((o) => !validBox(o.est.bbox_mm))
      ) {
        const ux = (face[2] - face[0]) / faceLen;
        const uy = (face[3] - face[1]) / faceLen;
        const nx = -uy;
        const ny = ux;
        const px = face[0] + ux * ((t0 + t1) / 2);
        const py = face[1] + uy * ((t0 + t1) / 2);
        const inIb = (x: number, y: number): boolean =>
          x >= ib[0] - 0.01 && x <= ib[2] + 0.01 &&
          y >= ib[1] - 0.01 && y <= ib[3] + 0.01;
        const plus = inIb(px + nx * wallGap, py + ny * wallGap);
        const minus = inIb(px - nx * wallGap, py - ny * wallGap);
        if (plus !== minus) {
          const out = plus ? -1 : 1;
          const thresh = tool.dia_mm - wallGap - 0.035;
          const blocked: [number, number][] = [];
          for (const other of qualifying) {
            if (isOutline(other)) continue;
            const sb = other.est.bbox_mm as Bbox;
            const iv = segClipInterval(face, sb, 0.021);
            if (iv === null) continue;
            let ext = -Infinity;
            for (const [cx, cy] of [
              [sb[0], sb[1]], [sb[2], sb[1]],
              [sb[0], sb[3]], [sb[2], sb[3]],
            ] as const) {
              ext = Math.max(ext,
                out * ((cx - face[0]) * nx + (cy - face[1]) * ny));
            }
            if (ext >= thresh) blocked.push([iv[0] - 0.03, iv[1] + 0.03]);
          }
          blocked.sort((a, b) => a[0] - b[0]);
          let cursor = u0;
          for (const [a, b] of blocked) {
            if (a > cursor + 0.01) return true;
            cursor = Math.max(cursor, b);
            if (cursor > u1) break;
          }
          if (u1 > cursor + 0.01) return true;
        }
      }
      return false;
    };
    // Proving-arc extent proof (v426arcsweepextent): an
    // arc/circle proving wall's face is the tangent segment
    // at the proving point, and wall_gap_arc_mm carries the
    // arc itself [cx, cy, r, a0Deg, sweepDeg]. Arcs overcut
    // whole-or-never (stepOvercutOffsets: every ~1 mm arc
    // sample must lie on a deeper boundary within 0.02, the
    // extent there positive), so a run of arc longer than
    // the sample spacing lying outside every qualifying
    // sibling bbox (expanded by the boundary tolerance)
    // cannot be shared: the arc's ring offset stays toolR
    // and at the proving point — interior to the arc, so
    // the attaining direction is radial — the ring sits
    // |wallGap - toolR| < toolR - 0.01 from the island and
    // clips. Sibling bboxes jointly covering the arc price
    // as today (east+west annular halves fly), as do
    // unknown / no-bbox siblings (an unseen sibling could
    // share the whole arc) and a covering sibling at any
    // radius: R22+ annular 5-degree chords sag past 0.02
    // and fly 0, but a fine-poly annular sibling flies 10
    // with the identical bbox, so sagitta no-fire is not
    // provable from stored fields. A shallow covering
    // extent likewise prices (stepextentfield's residual).
    // Anything inconsistent (bogus arc, face midpoint off
    // the arc, face not tangent, proving angle outside the
    // sweep or within 1 mm of arc of an end, arc bbox
    // outside the loop bbox, island not radial from the
    // proving point, convex r <= toolR whose offset arc
    // vanishes, gap inside the 0.02 margin bands) proves
    // nothing and falls back to the face guard.
    const arcProvesClip = (
      face: Face,
      arc: unknown,
      ib: Bbox,
      wallGap: number,
      loopBb: Bbox | null,
    ): boolean => {
      if (siblings === undefined) return false;
      const toolR = tool.dia_mm / 2;
      if (!(wallGap > 0.02 && wallGap < tool.dia_mm - 0.02 - 1e-9)) return false;
      if (
        !Array.isArray(arc) || arc.length !== 5 ||
        !arc.every((v) => typeof v === "number" && Number.isFinite(v))
      ) return false;
      const [cx, cy, r, a0, sweep] = arc as [number, number, number, number, number];
      if (!(r > 0.02) || !(sweep > 0) || sweep > 360) return false;
      const px = (face[0] + face[2]) / 2;
      const py = (face[1] + face[3]) / 2;
      const radial = Math.hypot(px - cx, py - cy);
      if (Math.abs(radial - r) > 0.01) return false;
      const ux = (px - cx) / radial;
      const uy = (py - cy) / radial;
      const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
      if (Math.abs(((face[2] - face[0]) * ux + (face[3] - face[1]) * uy) / faceLen) > 0.02) {
        return false;
      }
      const rel = ((Math.atan2(uy, ux) * 180 / Math.PI - a0) % 360 + 360) % 360;
      if (sweep < 360) {
        if (rel > sweep + 0.1) return false;
        const endMarginMm = r * Math.min(rel, sweep - rel) * Math.PI / 180;
        if (endMarginMm < 0.9) return false;
      }
      // Arc bbox (endpoints + cardinal angles in sweep) must
      // sit inside the loop bbox: the proving wall is part
      // of the loop outline.
      if (loopBb !== null) {
        let mnx = Infinity, mny = Infinity, mxx = -Infinity, myy = -Infinity;
        const eatDeg = (deg: number): void => {
          const a = deg * Math.PI / 180;
          const x = cx + r * Math.cos(a);
          const y = cy + r * Math.sin(a);
          mnx = Math.min(mnx, x); mxx = Math.max(mxx, x);
          mny = Math.min(mny, y); myy = Math.max(myy, y);
        };
        eatDeg(a0);
        eatDeg(a0 + sweep);
        for (const card of [0, 90, 180, 270]) {
          if (((card - a0) % 360 + 360) % 360 <= sweep) eatDeg(card);
        }
        if (
          mnx < loopBb[0] - TOL || mny < loopBb[1] - TOL ||
          mxx > loopBb[2] + TOL || myy > loopBb[3] + TOL
        ) return false;
      }
      // The island must lie radial from the proving point
      // (toward the centre on a convex arc, away on a
      // concave bite); a convex arc with r <= toolR has no
      // offset ring segment at the proving point.
      const qx = Math.max(ib[0], Math.min(px, ib[2]));
      const qy = Math.max(ib[1], Math.min(py, ib[3]));
      const vx = qx - px;
      const vy = qy - py;
      const vLen = Math.hypot(vx, vy);
      if (!(vLen > 0)) return false;
      const cosRadial = -(vx * ux + vy * uy) / vLen; // +1: island toward centre
      if (Math.abs(cosRadial) < 0.8) return false;
      if (cosRadial > 0 && r <= toolR + 0.02) return false;
      const outlineBb = mergedBb ?? ((e.loop_count ?? 1) === 1 ? loopBb : null);
      const boxes: Bbox[] = [];
      for (const other of qualifying) {
        const sb = other.est.bbox_mm;
        if (!validBox(sb)) return false;
        const isOutline = other.operation === "profile" &&
          outlineBb !== null &&
          sb[0] < outlineBb[0] - TOL && sb[1] < outlineBb[1] - TOL &&
          sb[2] > outlineBb[2] + TOL && sb[3] > outlineBb[3] + TOL;
        if (!isOutline) boxes.push(sb);
      }
      // Uncovered arc run: sampled every ~0.05 mm, a run
      // spanning > 1.1 mm guarantees a generator arc sample
      // (spacing <= 1 mm) outside every sibling bbox
      // expanded by the 0.02 boundary tolerance + rounding.
      const arcLen = r * sweep * Math.PI / 180;
      const n = Math.max(1, Math.min(20000, Math.ceil(arcLen / 0.05)));
      const stepMm = arcLen / n;
      let run = 0;
      for (let i = 0; i <= n; i++) {
        const a = (a0 + (sweep * i) / n) * Math.PI / 180;
        const x = cx + r * Math.cos(a);
        const y = cy + r * Math.sin(a);
        const covered = boxes.some((sb) =>
          x >= sb[0] - 0.021 && x <= sb[2] + 0.021 &&
          y >= sb[1] - 0.021 && y <= sb[3] + 0.021);
        run = covered ? 0 : run + 1;
        if ((run - 1) * stepMm > 1.1) return true;
      }
      return false;
    };
    // Reach-witness proof (v426reachfaceproof, see doc):
    // validation only — the geometry argument is in the doc.
    // Anything inconsistent is no signal and the hairline
    // bound prices as today.
    const reachWitnessProvesClip = (
      isl: NonNullable<typeof e.islands>[number],
      ib: Bbox,
      loopBb: Bbox | null,
      wallGap: number | undefined,
      bboxGap: number | null,
    ): boolean => {
      if (loopBb === null || !(tool.dia_mm > 0.02)) return false;
      // A bogus wall_gap_mm above the bbox side gap earns no
      // proof (boguswallgap bound, as the wall_gap arm).
      if (
        typeof wallGap === "number" && Number.isFinite(wallGap) &&
        wallGap >= 0 && bboxGap !== null && wallGap > bboxGap + 0.002
      ) return false;
      // Composition with v426islandthicknessfield: a recorded
      // hairline reach contradicts the witness and wins.
      const reach = (isl as { wall_reach_mm?: unknown }).wall_reach_mm;
      if (
        typeof reach === "number" && Number.isFinite(reach) &&
        reach >= 0 && reach < 0.01
      ) return false;
      const w = isl.reach_witness_mm;
      if (
        !Array.isArray(w) || w.length !== 6 ||
        !w.every((v) => typeof v === "number" && Number.isFinite(v))
      ) return false;
      const [px, py, fx1, fy1, fx2, fy2] = w as
        [number, number, number, number, number, number];
      if (
        px < ib[0] - 0.002 || px > ib[2] + 0.002 ||
        py < ib[1] - 0.002 || py > ib[3] + 0.002
      ) return false;
      for (const [x, y] of [[fx1, fy1], [fx2, fy2]] as const) {
        if (
          x < loopBb[0] - TOL || x > loopBb[2] + TOL ||
          y < loopBb[1] - TOL || y > loopBb[3] + TOL
        ) return false;
      }
      const dx = fx2 - fx1;
      const dy = fy2 - fy1;
      const l2 = dx * dx + dy * dy;
      if (!(Math.sqrt(l2) > 0.001)) return false;
      const t = ((px - fx1) * dx + (py - fy1) * dy) / l2;
      if (t < 0 || t > 1) return false;
      const d = Math.hypot(px - (fx1 + t * dx), py - (fy1 + t * dy));
      return d >= 0.01 - 1e-9;
    };
    // Curved proving-wall reach witness
    // (v426curvedprovingwall): beside a recorded gap in
    // [0.001, 0.01] at an arc/circle/poly proving wall, an
    // island-region point P at reach >= 0.01 from the proving
    // wall proves the island is not a hairline sliver: the
    // ring offset d in [0, toolR] on the proving wall meets
    // island within toolR - 0.01 at every d (d near 0 at the
    // gap point, d = toolR at radial/normal distance
    // |toolR - reach| or crossing the region), so no sibling
    // guard and no known sibling set. Radial reach for the
    // arc form [px, py, cx, cy, r] — tangent-line distance
    // overstates reach on a concave wall and is never read.
    // Poly form [px, py, ex1, ey1, ex2, ey2]: reach from the
    // proving edge. Validation bounds the witness to the
    // recorded tangent face (wall_gap_face_mm, required and
    // valid): P in the island bbox, P's projection on the
    // element within the face (sagitta slack for the arc),
    // element tangent parallel to the face, recorded gap
    // within the bbox-gap bound. Recorded gap 0 never proves
    // (exact circle-circle tangency flies). A hairline
    // wall_reach_mm, when that field is present, wins.
    // Anything else prices as today.
    const curvedWitnessProves = (
      isl: NonNullable<typeof e.islands>[number],
      ib: Bbox,
      loopBb: Bbox | null,
      wallGap: number,
      bboxGap: number | null,
    ): boolean => {
      if (loopBb === null) return false;
      if (!(tool.dia_mm > 0.02)) return false;
      if (!(wallGap >= 0.001 && wallGap <= 0.01)) return false;
      if (bboxGap !== null && wallGap > bboxGap + 0.002) return false;
      const wallReach = (isl as { wall_reach_mm?: unknown }).wall_reach_mm;
      if (
        typeof wallReach === "number" && Number.isFinite(wallReach) &&
        wallReach >= 0 && wallReach < 0.01
      ) return false;
      const face = isl.wall_gap_face_mm;
      if (!validFace(face, ib, loopBb, wallGap)) return false;
      const w = isl.curved_reach_witness_mm;
      if (
        !Array.isArray(w) || (w.length !== 5 && w.length !== 6) ||
        !w.every((v) => typeof v === "number" && Number.isFinite(v))
      ) return false;
      const [px, py] = w as [number, number];
      if (
        px < ib[0] - 0.002 || px > ib[2] + 0.002 ||
        py < ib[1] - 0.002 || py > ib[3] + 0.002
      ) return false;
      const faceLen = Math.hypot(face[2] - face[0], face[3] - face[1]);
      const distToFace = (x: number, y: number): number => {
        const dx = face[2] - face[0];
        const dy = face[3] - face[1];
        const t = Math.max(0, Math.min(1,
          ((x - face[0]) * dx + (y - face[1]) * dy) / (faceLen * faceLen)));
        return Math.hypot(x - (face[0] + t * dx), y - (face[1] + t * dy));
      };
      if (w.length === 5) {
        const [, , cx, cy, r] = w as [number, number, number, number, number];
        if (!(r > 0)) return false;
        const dc = Math.hypot(px - cx, py - cy);
        if (!(dc > 0)) return false;
        if (Math.abs(dc - r) < 0.01) return false;
        const wpx = cx + (r * (px - cx)) / dc;
        const wpy = cy + (r * (py - cy)) / dc;
        // Projection within the tangent face: the classifier
        // keeps it within 0.5 mm of arc from the proving
        // point, a sagitta of at most 0.125/r off the face
        // line, plus 3 dp rounding.
        if (distToFace(wpx, wpy) > 0.011 + 0.125 / r) return false;
        // Radius perpendicular to the face (tangent parallel):
        // angular slack for the 0.5 mm locality.
        const dot = Math.abs(
          ((px - cx) * (face[2] - face[0]) + (py - cy) * (face[3] - face[1])) /
          (dc * faceLen));
        return dot <= 0.5 / r + 0.02;
      }
      const [, , ex1, ey1, ex2, ey2] =
        w as [number, number, number, number, number, number];
      for (const [x, y] of [[ex1, ey1], [ex2, ey2]] as const) {
        if (
          x < loopBb[0] - TOL || x > loopBb[2] + TOL ||
          y < loopBb[1] - TOL || y > loopBb[3] + TOL
        ) return false;
      }
      const dx = ex2 - ex1;
      const dy = ey2 - ey1;
      const len = Math.hypot(dx, dy);
      if (!(len > 0)) return false;
      const t = ((px - ex1) * dx + (py - ey1) * dy) / (len * len);
      const projX = ex1 + t * dx;
      const projY = ey1 + t * dy;
      if (Math.hypot(px - projX, py - projY) < 0.01) return false;
      if (distToFace(projX, projY) > 0.021) return false;
      const cross = Math.abs(
        (dx * (face[3] - face[1]) - dy * (face[2] - face[0])) / (len * faceLen));
      return cross <= 0.02;
    };
    // Does this island prove its loop's finish clipped, under
    // the step-edge guard? Bbox proof against the loop bbox,
    // or the classifier's true wall_gap_mm. An island bbox
    // outside its loop bbox (3 dp rounding slack) is
    // hand-written nonsense and proves nothing. Hairline
    // bound (v426hairlinisland, see doc): a recorded
    // wall_gap_mm <= 0.01 or any bbox side gap <= 0.01 proves
    // nothing — gap + thickness < 0.01 escapes the ring and
    // thickness is not recorded. Invalid wall_gap_mm is no
    // signal and does not block the bbox proof.
    // wall_gap_mm above the bbox side gap (v426boguswallgap):
    // the true gap never exceeds that bound, so an overstated
    // value is geometrically impossible and earns no wall
    // proof — in particular not its weaker reaching-only
    // guard; only the bbox proof, with its proving-side touch
    // guard, stands. An understated wall_gap_mm is not
    // refutable from stored fields (a reentrant face can sit
    // anywhere inside the bbox gap) and is trusted exactly as
    // a classifier value; classifier values round down 3 dp
    // and never overstate the channel.
    // Corner channel (v426stepcornerchannel): the guard above
    // is per-island, so a sibling rescuing one channel also
    // guarded a second sub-dia bbox side gap it cannot rescue
    // (east 4.5 rescued + south 5.5 at EM6.35 flies 0, est
    // priced 22.734; planner already refuses that admission).
    // Face-vs-side: only a single-loop host that provably
    // fills its bbox as a rectangle (area + perimeter, as
    // islandStepRescue's rectFill) proves every bbox side is
    // a real wall — a non-rect host's bbox edge may be
    // attained elsewhere with the step face inside
    // (reentrant legit form), so it prices as today. On a
    // rect host, a sub-dia side gap with no qualifying
    // sibling sharing that side outward (positive overlap)
    // clips whatever another channel's step ring does;
    // both-sibling, partial-share, annular/interior-overlap,
    // no-bbox and unknown-sibling forms still price (gaps
    // 6/6 both-sibling flies 38 — the corner transition is
    // not proven from these records).
    const islandProvesClip = (
      isl: NonNullable<typeof e.islands>[number],
      loopBb: Bbox | null,
      identity?: LoopIdentity,
      noOutlineExemption = false,
    ): boolean => {
      const ib = isl.bbox_mm;
      if (!validBox(ib)) return false;
      if (loopBb !== null &&
          (ib[0] < loopBb[0] - 0.002 || ib[1] < loopBb[1] - 0.002 ||
           ib[2] > loopBb[2] + 0.002 || ib[3] > loopBb[3] + 0.002)) return false;
      let bboxGap: number | null = null;
      const wallGap = isl.wall_gap_mm;
      // Reach (v426islandthicknessfield): proven hairline
      // blocks every proof; proven thick lifts the hairline
      // bound below and the guarded proof stands.
      const reach = islandWallReach(isl, loopBb);
      if (reach !== null && reach < 0.01) return false;
      const thick = reach !== null && reach >= 0.01;
      if (
        !thick &&
        typeof wallGap === "number" && Number.isFinite(wallGap) &&
        wallGap >= 0 && wallGap <= 0.01
      ) {
        // Hairline bound, lifted only by a validated curved
        // proving-wall reach witness (v426curvedprovingwall);
        // recorded gap 0 and absent/bogus witness price as
        // today.
        const hairlineBboxGap = loopBb !== null
          ? Math.min(ib[0] - loopBb[0], loopBb[2] - ib[2], ib[1] - loopBb[1], loopBb[3] - ib[3])
          : null;
        return curvedWitnessProves(isl, ib, loopBb, wallGap, hairlineBboxGap);
      }
      if (loopBb !== null) {
        bboxGap = Math.min(ib[0] - loopBb[0], loopBb[2] - ib[2], ib[1] - loopBb[1], loopBb[3] - ib[3]);
      }
      // Hairline bound (v426reachfaceproof + thicknessfield):
      // a recorded gap <= 0.01 or bbox side gap <= 0.01
      // proves nothing alone. A valid reach witness (region
      // point >= 0.01 from its proving face) proves the clip
      // unconditionally — no sibling guard, known or
      // unknown. Without one, proven thick reach lifts the
      // bound into the guarded proof below; otherwise the
      // hairline bound prices as today.
      const hairlineBound =
        (typeof wallGap === "number" && Number.isFinite(wallGap) &&
          wallGap >= 0 && wallGap <= 0.01) ||
        (bboxGap !== null && bboxGap <= 0.01);
      if (hairlineBound) {
        if (reachWitnessProvesClip(isl, ib, loopBb, wallGap, bboxGap)) return true;
        if (!thick) return false;
      }
      if (loopBb !== null) {
        const gaps = [ib[0] - loopBb[0], loopBb[2] - ib[2], ib[1] - loopBb[1], loopBb[3] - ib[3]];
        const proving = gaps.map((g) => g < tool.dia_mm - 0.01 - 1e-9);
        if (proving.some(Boolean) && !stepPossible(ib, loopBb, proving, identity, noOutlineExemption)) return true;
        // Corner-channel proof (see doc above).
        const rectHost =
          mergedBb !== null &&
          loopBb.every((v, i) => Math.abs(v - mergedBb[i]!) <= 0.002) &&
          loopCount(layer) === 1 && !(e.child_outers?.length) &&
          typeof rawEst.area_mm2 === "number" && Number.isFinite(rawEst.area_mm2) &&
          Math.abs(rawEst.area_mm2 - (loopBb[2] - loopBb[0]) * (loopBb[3] - loopBb[1])) <=
            0.002 * ((loopBb[2] - loopBb[0]) + (loopBb[3] - loopBb[1])) + 0.002 &&
          typeof rawEst.perimeter_mm === "number" && Number.isFinite(rawEst.perimeter_mm) &&
          Math.abs(rawEst.perimeter_mm - 2 * ((loopBb[2] - loopBb[0]) + (loopBb[3] - loopBb[1]))) <= 0.011 &&
          (rawEst.shrink === undefined ||
            (Number.isFinite(rawEst.shrink) && Math.abs(rawEst.shrink - 8) <= 0.011));
        if (rectHost && siblings !== undefined && proving.some((pr, side) =>
          pr && qualifying.every((other) => {
            const sb = other.est.bbox_mm;
            if (!validBox(sb)) return false; // no bbox: cannot rule out
            if (ownDeeperLayer(other, sb, loopBb, identity)) return true;
            if (other.operation === "profile" &&
                sb[0] < loopBb[0] - TOL && sb[1] < loopBb[1] - TOL &&
                sb[2] > loopBb[2] + TOL && sb[3] > loopBb[3] + TOL) {
              return true; // part outline cannot rescue
            }
            // Interior overlap (annular / notch quadrant):
            // its step edge may ride a wall inside the bbox.
            if (Math.min(sb[2], loopBb[2]) - Math.max(sb[0], loopBb[0]) > TOL &&
                Math.min(sb[3], loopBb[3]) - Math.max(sb[1], loopBb[1]) > TOL) {
              return false;
            }
            // Sharing this side outward, with positive overlap
            // along it, may rescue this channel — price.
            const share = [
              Math.abs(sb[2] - loopBb[0]) <= TOL &&
                Math.min(sb[3], loopBb[3]) - Math.max(sb[1], loopBb[1]) > TOL,
              Math.abs(sb[0] - loopBb[2]) <= TOL &&
                Math.min(sb[3], loopBb[3]) - Math.max(sb[1], loopBb[1]) > TOL,
              Math.abs(sb[3] - loopBb[1]) <= TOL &&
                Math.min(sb[2], loopBb[2]) - Math.max(sb[0], loopBb[0]) > TOL,
              Math.abs(sb[1] - loopBb[3]) <= TOL &&
                Math.min(sb[2], loopBb[2]) - Math.max(sb[0], loopBb[0]) > TOL,
            ];
            return !share[side];
          }))) return true;
      }
      if (typeof wallGap !== "number" || !Number.isFinite(wallGap) || wallGap < 0) {
        return false;
      }
      if (bboxGap !== null && wallGap > bboxGap + 0.002) return false;
      // One channel's proof, shared by the proving, second
      // (v426secondchannelrecord / v426arcsecondchannel) and
      // third (v426thirdchannel) channels: an OR over the
      // recorded channels — a gate failure on one channel
      // falls through to the next, never returns false for
      // the whole island (old records carrying only
      // wall_gap3_*, or a legit/hairline wall_gap2, still
      // reach the third proof and vice versa).
      const channelProves = (
        gap: number,
        face: unknown,
        clip: unknown,
        arc?: unknown,
        noFaceFallback = false,
      ): boolean => {
        // Sub-toolR band (wallgapphantom §4.3): no step ring
        // rescues 0.01 < g < toolR - 0.01 (see doc), so
        // neither known siblings nor the guard are needed.
        // Recorded gaps are rounded down, so recorded > 0.01
        // proves true > 0.01.
        if (gap > 0.01 && gap < tool.dia_mm / 2 - 0.01 - 1e-9) return true;
        if (gap >= tool.dia_mm - 0.01 - 1e-9) return false;
        if (!validFace(face, ib, loopBb, gap)) {
          return noFaceFallback &&
            !stepPossible(ib, loopBb, null, identity, noOutlineExemption);
        }
        return intervalProvesClip(face, clip, gap, loopBb, ib) ||
          (arc !== undefined &&
            arcProvesClip(face, arc, ib, gap, loopBb)) ||
          !stepPossibleOnFace(face, loopBb, noOutlineExemption);
      };
      if (channelProves(wallGap, isl.wall_gap_face_mm, isl.wall_gap_clip_mm, isl.wall_gap_arc_mm, true)) {
        return true;
      }
      // Second/third channels: consistency gates — a hairline,
      // negative, non-finite, or below-the-proving-gap value
      // is hand-written nonsense and proves nothing for THAT
      // channel; the face must validate at its recorded gap
      // (no reaching-guard fallback); a face collinear with
      // an earlier channel's face (validated at that
      // channel's own recorded gap) is the same channel split
      // at a vertex. Absent fields price as today.
      const collinearWith = (
        face: [number, number, number, number],
        ref: unknown,
        refGap: unknown,
      ): boolean => {
        if (typeof refGap !== "number" || !validFace(ref, ib, loopBb, refGap)) {
          return false;
        }
        const dx = ref[2] - ref[0];
        const dy = ref[3] - ref[1];
        const len = Math.hypot(dx, dy);
        if (!(len > 0)) return false;
        const cross = (px: number, py: number) =>
          Math.abs((px - ref[0]) * dy - (py - ref[1]) * dx) / len;
        return cross(face[0], face[1]) <= 0.002 &&
          cross(face[2], face[3]) <= 0.002;
      };
      const extraChannelProves = (
        gap: unknown,
        face: unknown,
        clip: unknown,
        refs: [unknown, unknown][],
      ): boolean => {
        if (
          typeof gap !== "number" || !Number.isFinite(gap) ||
          gap <= 0.01 || gap < wallGap - 0.002
        ) return false;
        if (!validFace(face, ib, loopBb, gap)) return false;
        if (refs.some(([ref, refGap]) => collinearWith(face, ref, refGap))) {
          return false;
        }
        return channelProves(gap, face, clip);
      };
      if (extraChannelProves(
        isl.wall_gap2_mm, isl.wall_gap2_face_mm, isl.wall_gap2_clip_mm,
        [[isl.wall_gap_face_mm, wallGap]],
      )) return true;
      return extraChannelProves(
        isl.wall_gap3_mm, isl.wall_gap3_face_mm, isl.wall_gap3_clip_mm,
        [
          [isl.wall_gap_face_mm, wallGap],
          [isl.wall_gap2_face_mm, isl.wall_gap2_mm],
        ],
      );
    };
    const islands = e.islands!;
    // Child hosts: merged-present (v426loopislandchildclip)
    // and absent/bogus merged bbox bound-proven hosts
    // (v426loopislandabsentbbox) in one list; absent hosts
    // carry noOutlineExemption (no merged bbox to prove a
    // profile is the part outline) and perim-consistency
    // bounds. An island inside a valid child bbox belongs
    // to that child loop, smallest host winning: it proves
    // only the child clipped. Computed once for both
    // subtraction forms below.
    const boxArea = (b: Bbox) => (b[2] - b[0]) * (b[3] - b[1]);
    const boxInside = (inner: Bbox, outer: Bbox) =>
      inner[0] >= outer[0] - 0.002 && inner[1] >= outer[1] - 0.002 &&
      inner[2] <= outer[2] + 0.002 && inner[3] <= outer[3] + 0.002;
    const perimConsistent = (perim: unknown, b: Bbox): boolean =>
      typeof perim === "number" && Number.isFinite(perim) && perim > 0 &&
      perim >= 2 * Math.max(b[2] - b[0], b[3] - b[1]) - 0.01;
    const childHosts: {
      index: number; box: Bbox; identity: LoopIdentity; noOutline: boolean;
    }[] = [];
    if (mergedBb !== null) {
      (e.child_outers ?? []).forEach((child, ci) => {
        const cb = child.bbox_mm;
        if (validBox(cb) && boxInside(cb, mergedBb) && boxArea(cb) < boxArea(mergedBb)) {
          childHosts.push({ index: ci, box: cb, identity: { perim: child.perimeter_mm, shrink: child.shrink }, noOutline: false });
        }
      });
    } else if ((e.child_outers?.length ?? 0) > 0) {
      const bounds: Bbox[] = [];
      for (const ring of Array.isArray(e.loop_rings) ? e.loop_rings : []) {
        if (ring !== null && typeof ring === "object" && validBox(ring.bbox_mm) && perimConsistent(ring.perim_mm, ring.bbox_mm)) {
          bounds.push(ring.bbox_mm);
        }
      }
      for (const isl of islands) {
        if (validBox(isl.bbox_mm) && perimConsistent(isl.perim_mm, isl.bbox_mm)) {
          bounds.push(isl.bbox_mm);
        }
      }
      (e.child_outers ?? []).forEach((child, ci) => {
        const cb = child.bbox_mm;
        if (
          validBox(cb) && perimConsistent(child.perimeter_mm, cb) &&
          bounds.some((b) => boxInside(cb, b) && boxArea(cb) < boxArea(b))
        ) {
          childHosts.push({ index: ci, box: cb, identity: { perim: child.perimeter_mm, shrink: child.shrink }, noOutline: true });
        }
      });
    }
    // Host search (v426recordcountexplosion): the host is
    // the smallest-area child box containing the island,
    // earliest index on ties — scanning every host per
    // island is O(islands x children) (1000+1000 ~110 ms,
    // 3000+3000 ~1.4 s/call on base). Sort hosts by
    // (area, index) so the FIRST containing host is the
    // same host the full scan picks; identical boxes dedupe
    // to their earliest index (same box, same area, the
    // earliest wins the tie, identity included). Past 64
    // hosts a uniform grid over the merged bbox indexes
    // hosts by the cells they cover (hosts covering >256
    // cells ride a big list): boxInside admits an island
    // up to 0.002 outside its host, so a containing host's
    // box expanded by that 0.002 tolerance contains the
    // island's centre (centre >= ib[0] >= outer[0]-0.002,
    // centre <= ib[2] <= outer[2]+0.002, same in y) —
    // indexing the expanded box makes the centre cell +
    // big list a complete candidate set even when a cell
    // boundary falls between centre and host edge
    // (verifier §5: unexpanded, the grid missed the host
    // and misattributed the island to the parent).
    // Candidates merge back into (area, index) order.
    // Exact same host, near-linear time; no count cap —
    // legit perforated layers keep exact attribution at
    // any count.
    type ChildHost = (typeof childHosts)[number];
    const hostSeen = new Set<string>();
    const sortedHosts: ChildHost[] = [];
    for (const h of [...childHosts].sort(
      (a, b) => boxArea(a.box) - boxArea(b.box) || a.index - b.index,
    )) {
      const key = h.box.join(",");
      if (hostSeen.has(key)) continue;
      hostSeen.add(key);
      sortedHosts.push(h);
    }
    const hostRank = new Map<ChildHost, number>(
      sortedHosts.map((h, i) => [h, i]),
    );
    let hostCandidates: ((ib: Bbox) => ChildHost[]) | null = null;
    if (mergedBb !== null && sortedHosts.length > 64) {
      const [mx0, my0, mx1, my1] = mergedBb;
      const g = Math.min(64, Math.max(1, Math.round(Math.sqrt(sortedHosts.length))));
      const cellOf = (v: number, lo: number, hi: number) =>
        Math.min(g - 1, Math.max(0, Math.floor(((v - lo) / Math.max(hi - lo, 1e-9)) * g)));
      const cells = new Map<number, ChildHost[]>();
      const big: ChildHost[] = [];
      for (const h of sortedHosts) {
        // Index the box expanded by the 0.002 boxInside
        // tolerance (see above), not the raw box.
        const cx0 = cellOf(h.box[0] - 0.002, mx0, mx1);
        const cx1 = cellOf(h.box[2] + 0.002, mx0, mx1);
        const cy0 = cellOf(h.box[1] - 0.002, my0, my1);
        const cy1 = cellOf(h.box[3] + 0.002, my0, my1);
        if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 256) {
          big.push(h);
          continue;
        }
        for (let cx = cx0; cx <= cx1; cx++) {
          for (let cy = cy0; cy <= cy1; cy++) {
            const k = cy * g + cx;
            const list = cells.get(k);
            if (list) list.push(h);
            else cells.set(k, [h]);
          }
        }
      }
      hostCandidates = (ib: Bbox) => {
        const cx = cellOf((ib[0] + ib[2]) / 2, mx0, mx1);
        const cy = cellOf((ib[1] + ib[3]) / 2, my0, my1);
        const cell = cells.get(cy * g + cx) ?? [];
        if (big.length === 0) return cell;
        // Merge cell + big, both already in rank order.
        const out: ChildHost[] = [];
        let i = 0;
        let j = 0;
        while (i < cell.length && j < big.length) {
          if (hostRank.get(cell[i]!)! < hostRank.get(big[j]!)!) out.push(cell[i++]!);
          else out.push(big[j++]!);
        }
        return out.concat(cell.slice(i), big.slice(j));
      };
    }
    const islandChild = new Map<number, number>();
    // Islands whose absent loop_index the child host proof
    // completes for the attributed gate (v426childhostattrib,
    // see doc): recorded gap consistent with a unique
    // smallest host. Everything else keeps today's gate.
    const childCompleted = new Set<number>();
    const clippedChildren = new Set<number>();
    // Stabbing index past a small host count
    // (v426stabbingindex): the per-island linear scan below
    // is quadratic in islands x hosts for distinct
    // near-duplicate hosts; the index returns exactly the
    // scan's smallest-area containing host (tol 0.002 =
    // boxInside's), ties earliest host first.
    const hostIndex = childHosts.length > 32
      ? buildHostIndex(childHosts.map((h) => ({ box: h.box, value: h })))
      : null;
    islands.forEach((isl, ii) => {
      const ib = isl.bbox_mm;
      if (!validBox(ib)) return;
      let host = -1;
      let hostBox: Bbox | null = null;
      let hostIdentity: LoopIdentity | undefined;
      let hostNoOutline = false;
      // Wall-gap host refutation (v426islandoutsidechild +
      // v426childboguswide, one proof with
      // bogusWideRecordedHosts): wall_gap_mm is the distance
      // to the HOST wall, and the true gap to a child wall
      // never exceeds the bbox side gap to that child's bbox
      // — so a recorded wall_gap above that bound cannot
      // describe a child island; it is a parent island inside
      // the child bbox but outside the child loop (reentrant
      // notch), whatever its loop_index. The host is the
      // smallest child the wall_gap does not refute; refuted
      // by every containing child, the island attributes to
      // the parent below. Absent/invalid wall_gap is no
      // signal and keeps the smallest-host rule byte-identical.
      const wg0 = isl.wall_gap_mm;
      const wgUsable =
        typeof wg0 === "number" && Number.isFinite(wg0) && wg0 >= 0;
      const wgRefutes = (box: Bbox): boolean =>
        wgUsable && wg0! > Math.min(
          ib[0] - box[0], box[2] - ib[2],
          ib[1] - box[1], box[3] - ib[3],
        ) + 0.002;
      if (hostIndex !== null) {
        const h = hostIndex.query(ib, 0.002, wgUsable ? wg0 : undefined);
        if (h !== null) {
          host = h.index;
          hostBox = h.box;
          hostIdentity = h.identity;
          hostNoOutline = h.noOutline;
        }
      } else {
        for (const h of hostCandidates ? hostCandidates(ib) : sortedHosts) {
          if (boxInside(ib, h.box) && !wgRefutes(h.box)) {
            host = h.index;
            hostBox = h.box;
            hostIdentity = h.identity;
            hostNoOutline = h.noOutline;
            break;
          }
        }
      }
      if (host < 0 || hostBox === null) return;
      // Unique-smallest-host tie count for the child-host
      // completion proof (v426childhostattrib): the fast
      // search above returns the smallest host (earliest on
      // ties, identical boxes deduped), but completion
      // requires the smallest containing host to be unique
      // among ALL child hosts — identical boxes are
      // ambiguous. Counted only for absent loop_index
      // islands (the only completion candidates), bounded
      // at 2.
      let hostTies = 1;
      if (isl.loop_index === undefined) {
        hostTies = 0;
        const hostArea = boxArea(hostBox);
        for (const h of childHosts) {
          if (boxArea(h.box) === hostArea && boxInside(ib, h.box) && !wgRefutes(h.box)) {
            hostTies += 1;
            if (hostTies > 1) break;
          }
        }
      }
      // Provenance guard (merged-present only): parent
      // island in a reentrant child notch / loop_index 0
      // single-loop forms host on the parent (see git
      // history v426islandnotchattrib); absent-bbox hosts
      // are bound-proven and skip it. The wall-gap refutation
      // above already removed the inconsistent-wall_gap
      // forms, so only the unattributed form remains here.
      if (!hostNoOutline && isl.loop_index === 0 && loopCount(layer) === 1) {
        const rings0 = e.loop_rings;
        const attributed =
          Array.isArray(rings0) && rings0.length === 1 &&
          rings0[0] !== null && typeof rings0[0] === "object" &&
          e.island_count === islands.length &&
          typeof e.perimeter_mm === "number" && Number.isFinite(e.perimeter_mm) &&
          Math.abs(rings0[0]!.perim_mm - e.perimeter_mm) <= 0.0025 &&
          (e.shrink === undefined ||
            (Number.isFinite(e.shrink) && Math.abs(rings0[0]!.shrink - e.shrink) <= 0.0025));
        if (!attributed) return;
      }
      islandChild.set(ii, host);
      if (isl.loop_index === undefined && hostTies === 1) {
        const wg = isl.wall_gap_mm;
        const childBboxGap = Math.min(
          ib[0] - hostBox[0], hostBox[2] - ib[2],
          ib[1] - hostBox[1], hostBox[3] - ib[3],
        );
        if (
          typeof wg === "number" && Number.isFinite(wg) && wg >= 0 &&
          wg <= childBboxGap + 0.002
        ) childCompleted.add(ii);
      }
      if (
        plausibleRecordPerim(isl.perim_mm) &&
        (!hostNoOutline || perimConsistent(isl.perim_mm, ib)) &&
        islandProvesClip(isl, hostBox, hostIdentity, hostNoOutline)
      ) {
        clippedChildren.add(host);
      }
    });
    // Vanishing-loop islands (v426islandvanishloopattr, see
    // doc): a child-hosted island drops with its vanishing
    // child; a loop-attributed island drops with its
    // collapse-proven vanishing loop. Filled hosts form a
    // ring and their islands stand; hostile collapse values
    // (negative/NaN/non-finite) are no proof and stand.
    const vanishToolR = tool.dia_mm / 2.0;
    islands.forEach((isl, ii) => {
      const hostChild = islandChild.get(ii);
      if (hostChild === undefined) return;
      const child = (e.child_outers ?? [])[hostChild]!;
      if (
        !childFilledPerim(child, vanishToolR).filled &&
        typeof child.collapse_mm === "number" &&
        Number.isFinite(child.collapse_mm) &&
        child.collapse_mm >= 0 && child.collapse_mm <= vanishToolR &&
        !vanishRescuePossible(
          plausibleRecordBox(child.bbox_mm) ? child.bbox_mm : mergedVanishBb,
          child.perimeter_mm, child.shrink) &&
        !bandFormsAt(child.collapse_bands_mm, vanishToolR)
      ) {
        vanishIslands.add(ii);
      }
    });
    const vRings = e.loop_rings;
    const vLoops = e.loop_count;
    if (
      Array.isArray(vRings) && vLoops !== undefined &&
      plausibleLoopCount(vLoops) && vRings.length === vLoops &&
      e.island_count === islands.length &&
      islands.every((isl) =>
        plausibleRecordPerim(isl.perim_mm) &&
        (vLoops === 1
          ? isl.loop_index === undefined || isl.loop_index === 0
          : Number.isInteger(isl.loop_index) &&
            isl.loop_index! >= 0 && isl.loop_index! < vLoops))
    ) {
      const vTol = 0.0015 * vLoops + 0.001; // 3 dp rounding per record + merged
      const vConsistent =
        vRings.every((r) =>
          r !== null && typeof r === "object" &&
          typeof r.perim_mm === "number" && r.perim_mm > 0 &&
          Number.isFinite(r.perim_mm) && Number.isFinite(r.shrink) &&
          Array.isArray(r.notches)) &&
        typeof e.perimeter_mm === "number" && Number.isFinite(e.perimeter_mm) &&
        Math.abs(vRings.reduce((sum, r) => sum + r.perim_mm, 0) - e.perimeter_mm) <= vTol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) &&
            Math.abs(vRings.reduce((sum, r) => sum + r.shrink, 0) - e.shrink) <= vTol));
      if (vConsistent) {
        islands.forEach((isl, ii) => {
          // A child-hosted island belongs to its child (above),
          // never to its loop_index loop.
          if (islandChild.has(ii)) return;
          const ring = vRings[vLoops === 1 ? 0 : isl.loop_index!]!;
          if (
            vanishingProven(ring.collapse_mm, ring.notches, vanishToolR) &&
            !bandFormsAt(ring.collapse_bands_mm, vanishToolR) &&
            !vanishRescuePossible(
              plausibleRecordBox(ring.bbox_mm) ? ring.bbox_mm : mergedVanishBb,
              ring.perim_mm, ring.shrink)
          ) {
            vanishIslands.add(ii);
          }
        });
      }
    }
    // Single loop, no child outer: a proven clip flies no
    // moves at all, so the price is 0 (approach/retract
    // terms included). No attribution needed — there is
    // only one loop the island can belong to.
    if (loopCount(layer) === 1 && !(e.child_outers?.length)) {
      if (islands.some((isl) => islandProvesClip(isl, mergedBb, { perim: e.perimeter_mm, shrink: e.shrink }))) return 0;
    }
    // Attributed per-loop subtraction: complete, consistent
    // attribution only. Anything absent or inconsistent
    // prices as today below, never invented. An island with
    // no loop_index resolves its host by strict ring
    // containment (inferredIslandHost: absent/invalid
    // wall_gap_mm reads the host bbox gap, recorded
    // > 0.01 reads the recorded proof) and subtracts under
    // the same islandProvesClip proof + step-edge guard as
    // attributed.
    const rings = e.loop_rings;
    const loops = e.loop_count;
    const toolR = tool.dia_mm / 2.0;
    const resolvedHost = islands.map((isl, ii) =>
      Number.isInteger(isl.loop_index) &&
        isl.loop_index! >= 0 && loops !== undefined && isl.loop_index! < loops
        ? isl.loop_index!
        : inferredIslandHost(layer, isl, islandChild.has(ii), mergedBb));
    // prices as today below, never invented. A bogus-wide
    // recorded gap resolves its host through the shared
    // bogusWideRecordedHosts proof (v426boguswiderecorded);
    // islandProvesClip's bbox proof against that host ring
    // then decides the clip exactly as attributed, step-edge
    // guard included — the overstated wall_gap itself earns
    // no wall proof.
    const bogusWide = bogusWideRecordedHosts(layer);
    const resolvedHosts = islands.map((isl, ii) =>
      resolvedHost[ii] ?? bogusWide.get(ii)?.host ?? -1);
    if (
      Array.isArray(rings) && loops !== undefined &&
      plausibleLoopCount(loops) && rings.length === loops &&
      rings.every((r) => r !== null && typeof r === "object") &&
      e.island_count === islands.length &&
      islands.every((isl, ii) =>
        // Child-hosted exemption is bounded by the
        // completion proof (v426childhostattrib): bbox
        // containment alone also matches reentrant parent
        // islands and ambiguous equal hosts, which refuse.
        (resolvedHosts[ii]! >= 0 || childCompleted.has(ii)) &&
        (resolvedHosts[ii]! >= 0 || islandChild.has(ii)) &&
        plausibleRecordPerim(isl.perim_mm) && islandPerimConsistent(isl) &&
        validBox(isl.bbox_mm))
    ) {
      const contours = rings.map((r) => loopContourLen(r.perim_mm, r.shrink, toolR, r.trim_events, r.tip_arcs));
      const tol = 0.0015 * loops + 0.001; // 3 dp rounding per record + merged
      const perimSum = rings.reduce((s, r) => s + r.perim_mm, 0);
      const shrinkSum = rings.reduce((s, r) => s + r.shrink, 0);
      const consistent =
        rings.every((r, i) =>
          r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
          Number.isFinite(r.shrink) && r.shrink >= 0 && contours[i]! > 0 &&
          (r.bbox_mm === undefined || validBox(r.bbox_mm))) &&
        typeof e.perimeter_mm === "number" && Number.isFinite(e.perimeter_mm) &&
        Math.abs(perimSum - e.perimeter_mm) <= tol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol));
      if (consistent) {
        const clipped = new Set<number>();
        islands.forEach((isl, ii) => {
          // A child-hosted island's gap is to the child
          // wall; it never proves its loop_index loop
          // clipped (v426loopislandchildclip).
          if (islandChild.has(ii)) return;
          const ring = rings[resolvedHosts[ii]!]!;
          const loopBb = validBox(ring.bbox_mm)
            ? ring.bbox_mm
            : loops === 1 ? mergedBb : null;
          if (islandProvesClip(isl, loopBb, { perim: ring.perim_mm, shrink: ring.shrink })) clipped.add(resolvedHosts[ii]!);
        });
        if (clipped.size > 0) {
          // Price what flies: remaining loops, their islands,
          // and child outers (a child loop flies even when
          // its parent loop clips), per contour, with the
          // entered/approach/retract terms recomputed for
          // the contours actually entered.
          const depth = depthMm(layer);
          const feed = Math.max(tool.feed_mm_s, 0.1);
          const plunge = Math.max(tool.plunge_mm_s, 0.1);
          const gap = clearanceGapMm(layer, st);
          let total = 0;
          let entered = 0;
          rings.forEach((r, i) => {
            if (clipped.has(i)) return;
            const contour = contours[i]!;
            total += (contour + Math.hypot(contour, depth)) / feed;
            entered += 1;
          });
          islands.forEach((isl, ii) => {
            if (vanishIslands.has(ii)) return;
            const hostChild = islandChild.get(ii);
            if (
              hostChild !== undefined
                ? clippedChildren.has(hostChild)
                : clipped.has(resolvedHosts[ii]!)
            ) return;
            const contour = islandContourLen(isl, toolR);
            if (contour === null) return; // vanished: no contour, no entry
            total += (contour + Math.hypot(contour, depth)) / feed;
            entered += 1;
          });
          for (const [ci, child] of (e.child_outers ?? []).entries()) {
            if (clippedChildren.has(ci)) continue;
            if (!plausibleRecordPerim(child.perimeter_mm)) continue;
            // Vanishing child (collapse <= toolR) flies no
            // ring here either (v426steinerchild; sliver band
            // above toolR stays priced, v426steinersliver pin
            // at the main child term below) — unless a notch
            // fills for this tool, when the filled outline
            // forms the contour (v426fillednotchchild).
            const filledChild = childFilledPerim(child, toolR);
            if (
              !filledChild.filled &&
              plausibleCollapse(child.collapse_mm) &&
              child.collapse_mm <= toolR &&
              !bandFormsAt(child.collapse_bands_mm, toolR)
            ) {
              const bound = childVanishBound(child);
              if (bound === null) continue;
              total += (bound + Math.hypot(bound, depth)) / feed;
              entered += 1;
              continue;
            }
            const childContour = filledChild.filled
              ? filledChildContour(child, filledChild.perim, toolR)
              : childContourLength(child, toolR);
            if (!(childContour > 0)) {
              const bound = childVanishBound(child);
              if (bound === null) continue;
              total += (bound + Math.hypot(bound, depth)) / feed;
              entered += 1;
              continue;
            }
            total += (childContour + Math.hypot(childContour, depth)) / feed;
            entered += 1;
          }
          if (entered === 0) return 0;
          total += (entered * gap) / plunge;
          total += APPROACH_MM / RAPID_MM_S;
          total += ((entered - 1) * (gap + depth + APPROACH_MM)) / RAPID_MM_S;
          total += (gap + depth) / RAPID_MM_S;
          return total;
        }
      }
    }
    // Child-loop attribution (v426childclipprice,
    // generalized v426loopislandchildclip): child_outers
    // with no complete loop_rings subtraction above — a
    // single parent loop (the parent is a host too) or a
    // multi-loop layer (child hosts only; a parent loop
    // subtracts only through the attributed form above).
    // Sets clippedLoops/clippedIslands for the fallthrough
    // pricing below, from the child hosts computed above.
    if ((e.child_outers?.length ?? 0) > 0 && mergedBb !== null) {
      const bb = mergedBb;
      for (const ci of clippedChildren) clippedLoops.add(ci + 1);
      for (const [ii, ci] of islandChild) {
        if (clippedChildren.has(ci)) clippedIslands.add(ii);
      }
      if (loopCount(layer) === 1) {
        // Parent host: every island not child-hosted and
        // inside the layer bbox attributes to the parent
        // (an island inside an invalid / outside /
        // layer-sized child included — that child is not
        // a host and cannot shield the parent clip).
        const parentIslands: number[] = [];
        islands.forEach((isl, ii) => {
          if (islandChild.has(ii)) return;
          const ib = isl.bbox_mm;
          if (!validBox(ib) || !boxInside(ib, bb)) return;
          parentIslands.push(ii);
          if (islandProvesClip(isl, bb, { perim: e.perimeter_mm, shrink: e.shrink })) clippedLoops.add(0);
        });
        if (clippedLoops.has(0)) {
          for (const ii of parentIslands) clippedIslands.add(ii);
        }
      }
    }
    // Absent/bogus merged bbox fallthrough
    // (v426loopislandabsentbbox): bound-proven clipped
    // children subtract with their islands; a clean child's
    // islands stand. Single-loop parent proof is wall_gap_mm
    // only — no parent bbox, no bbox gap — under the same
    // step-edge guard with no outline exemption; islands not
    // child-hosted attribute to the parent (there is one
    // loop they can belong to). Multi-loop parent loops
    // subtract only through the attributed form above.
    if (mergedBb === null && (e.child_outers?.length ?? 0) > 0) {
      for (const ci of clippedChildren) clippedLoops.add(ci + 1);
      for (const [ii, ci] of islandChild) {
        if (clippedChildren.has(ci)) clippedIslands.add(ii);
      }
      if ((e.loop_count ?? 1) === 1) {
        const parentIslands: number[] = [];
        islands.forEach((isl, ii) => {
          if (islandChild.has(ii)) return;
          if (!validBox(isl.bbox_mm)) return;
          parentIslands.push(ii);
          if (
            perimConsistent(isl.perim_mm, isl.bbox_mm) &&
            islandProvesClip(isl, null, { perim: e.perimeter_mm, shrink: e.shrink }, true)
          ) {
            clippedLoops.add(0);
          }
        });
        if (clippedLoops.has(0)) {
          for (const ii of parentIslands) clippedIslands.add(ii);
        }
      }
    }
    for (const ii of vanishIslands) clippedIslands.add(ii);
  }
  const perim = e.perimeter_mm ?? 0;
  const depth = depthMm(layer);
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  const gap = clearanceGapMm(layer, st);
  const contours = loopCount(layer);
  // The finish contour is the wall contour: the loop offset by
  // exactly the tool radius — inward for a pocket wall and a
  // through-cut, outward for an outer profile (buildPocket /
  // buildProfile finish passes; a centred through-cut finish
  // would re-gouge the band the rough pass saved, and pricing
  // it centred over-charged the minimal 40x8 slot 6.40 s of
  // contour feed against 4.72 s flown — roughfinish §4.3).
  // The inward contour length is perim - shrink*toolR with the
  // classifier's merged loop-shrink sum (sharp rectangle 8,
  // rounded 2*pi — the Steiner term the old pocket branch
  // charged every outline); without a shrink (stored ests
  // predating the field) the fallback is Steiner per loop,
  // estProfile's contour. The outward contour is the same
  // round-join offset the rough pass flies — the exact outward
  // factor (outerContourPerim), not the miter sum this branch
  // once charged (sharp rect flown 115.949, miter 121.400;
  // v426outersteiner).
  const toolR = tool.dia_mm / 2.0;
  let contourPerim: number;
  if (layer.operation === "pocket" || isThroughCut(layer)) {
    const shrink = e.shrink ?? null;
    // shrinkFactor guards the degenerate cases: absent
    // (stored ests; census at shrinkFactor), hairpin-exploded
    // (~7e15 stored/hand-written class), negative or
    // non-finite shrink all price the Steiner factor, so
    // the contour below is the Steiner contour — never
    // clamped to 0 (finish priced free) and never exploded.
    const shrunk = shrunkContourLen(perim, shrink, toolR, e.tip_arcs, contours);
    contourPerim =
      aggregateTrimContour(layer, contours, toolR) ??
      (shrunk > 0 ? shrunk : perim - 2 * Math.PI * toolR * contours);
    // Bay contour (v426bayhostcompose): a proven single-loop
    // bay's finish contour is its true offset length at
    // toolR, not the shrink-form decay (80x80 r5: 320.257
    // vs 302.924 at d=3.175, estFinish 21.055 vs flown
    // 22.011). Past the land/collapse bound the contour
    // does not form and the shrink-form stands (the
    // vanishing logic below zeroes a proven-vanished loop).
    if (layer.operation === "pocket" && contours === 1 && toolR > 0) {
      // Gross outline area: net area + island discs (pi/4 of
      // bbox; a rect island misses the proof and refuses).
      let gross = e.area_mm2 ?? 0;
      for (const isl of e.islands ?? []) {
        const ib = isl.bbox_mm;
        if (Array.isArray(ib) && ib.every(Number.isFinite)) {
          gross += (Math.PI / 4) * (ib[2] - ib[0]) * (ib[3] - ib[1]);
        }
      }
      const bay = bayOuterForm(e, gross);
      if (
        bay !== null &&
        toolR <
          (bay.c !== null
            ? Math.min(bay.c - bay.r, bay.W - bay.c + bay.r) + 0.1
            : bay.W / 2 - bay.r + 0.1) &&
        toolR < Math.min(bay.W, bay.H) / 2 &&
        (bay.c !== null || bay.collapse === null || toolR < bay.collapse)
      ) {
        contourPerim = bayRingLen(bay, toolR);
      }
    }
  } else {
    contourPerim = outerContourPerim(e, perim, contours, toolR);
  }
  contourPerim = Math.max(0, contourPerim);
  // A clipped parent loop flies no wall contour (the child
  // loops below still price theirs).
  if (clippedLoops.has(0)) contourPerim = 0;
  // Vanishing loops (v426helicalvanishfinish, helicalunequal-
  // finish §4.3): a pocket/through-cut loop whose inward
  // offset at toolR forms no ring flies no flat revolution
  // and is never entered (buildPocket finish skips it whole).
  // loop_rings.collapse_mm proves it — the estPocket ringfit
  // skip test (0 <= collapse <= toolR, filled-notch exception:
  // a ledge notch's filled outline forms a ring where the raw
  // outline collapses) — on complete, consistent records only
  // (length == contours, perim/shrink sums matching the merged
  // est within 3 dp rounding, the estProfile guard).
  // contour_i <= 0 alone proves nothing (a spike loop's linear
  // contour reads negative while its ring forms, shrinklarge),
  // and an outward contour never vanishes. Where a loop
  // vanishes, the flat term is the flown loops' per-loop
  // contour sum (trimmedShrinkFactor, the estPocket tail form:
  // collapse above toolR is the ring-formed proof) and the
  // entered count drops it; all-vanishing prices no feed or
  // entry at all. A single-loop contourPerim <= 0 layer
  // (perim <= 2*pi*toolR — no ring at toolR fits inside it)
  // likewise enters zero main contours instead of keeping the
  // approach bundle over zero feed; multi-loop without records
  // cannot prove which loops vanish and prices as today. The
  // helical term below is unchanged (the adjacent per-loop
  // hypot slice owns it), except all-vanishing zeroes it with
  // the feed. Islands/children below still price theirs.
  //
  // Step-edge rescue (islandvanishloopattr §4.2,
  // v426vanishstepedge): the collapse proof alone does not
  // prove the loop flies nothing — a deeper sibling sharing
  // the loop's boundary puts the F13 overcut ring at offset
  // min(toolR, toolR - extent) on the shared segments, and a
  // whole-arc loop flies where the uniform offset vanishes
  // (circle r3 + deeper annulus: offset-0 ring r3 flown,
  // est 0). Line-shared forms do not rescue (rect 20x6 +
  // deeper long wall flies 0 — the shortened shared interval
  // leaves uniform shoulders crossing the opposite offset),
  // but the stored records cannot distinguish them from the
  // arc form, so the drop is guarded like the island-clip
  // zero: it fires only when the sibling set is known and no
  // qualifying deeper/profile sibling of the same part can
  // share the loop's boundary (bbox touching/overlapping/
  // containing the loop bbox — ring bbox when recorded, else
  // the merged bbox; an invalid sibling bbox or a missing
  // loop bbox cannot rule sharing out). The host loop's own
  // deeper layer (same outline identity) and an outline
  // profile strictly containing the merged bbox cannot share
  // the boundary and do not guard, mirroring stepPossible.
  // A guarded loop prices at the offset-0 bound: flat
  // perim_i (ring offset in [0, toolR], so the flown length
  // is at most perim_i for shrink >= 0; a negative shrink
  // adds its toolR share) + hypot(bound, depth) helical in
  // place of its helical share + one entry — exact for the
  // full-extent circle, the phantom cap for the rect form.
  // Pocket only: buildProfile has no F13 deeper regions, so
  // a through-cut vanishing loop drops beside any sibling.
  // The single-loop contourPerim <= 0 form guards the same
  // way when no loop_rings record exists; a present record
  // that does not prove vanishing (bogus/filled collapse)
  // prices as today.
  const rescuedVanish: { index: number; bound: number }[] = [];
  let flatLen = contourPerim;
  let enteredMain = clippedLoops.has(0) ? 0 : contours;
  if (contours === 1 && contourPerim <= 0) enteredMain = 0;
  if (
    contours === 1 && contourPerim <= 0 && !clippedLoops.has(0) &&
    e.loop_rings === undefined && plausibleRecordPerim(perim) &&
    vanishRescuePossible(mergedVanishBb, perim, e.shrink)
  ) {
    const negShrink = typeof e.shrink === "number" && Number.isFinite(e.shrink)
      ? Math.min(Math.max(0, -e.shrink), 100)
      : 0;
    const bound = perim + negShrink * toolR;
    flatLen = bound;
    enteredMain = 1;
    rescuedVanish.push({ index: 0, bound });
  }
  if (
    !clippedLoops.has(0) &&
    (layer.operation === "pocket" || isThroughCut(layer)) &&
    toolR > 0 && Number.isFinite(toolR)
  ) {
    const rings = e.loop_rings;
    if (
      Array.isArray(rings) && rings.length === contours &&
      rings.every((r) => r !== null && typeof r === "object")
    ) {
      const tol = 0.0015 * contours + 0.001; // 3 dp rounding per record + merged
      const perimSum = rings.reduce((s, r) => s + r.perim_mm, 0);
      const shrinkSum = rings.reduce((s, r) => s + r.shrink, 0);
      const consistent =
        rings.every(
          (r) =>
            r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
            Number.isFinite(r.shrink) && Array.isArray(r.notches),
        ) &&
        Math.abs(perimSum - perim) <= tol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol));
      if (consistent) {
        // Malformed notch entries prove nothing either way
        // (vanishingProven shared with island/helical
        // readers); trim_events proving a positive contour
        // at toolR also stand (trimregimepiecewise).
        const vanishing = rings.map((r) =>
          vanishingProven(r.collapse_mm, r.notches, toolR) &&
          !bandFormsAt(r.collapse_bands_mm, toolR) &&
          !(plausibleTrimEvents(r.trim_events, r.perim_mm) &&
            trimContourLen(r.perim_mm, r.shrink, toolR, r.trim_events) > 0),
        );
        if (vanishing.some(Boolean)) {
          flatLen = 0;
          enteredMain = 0;
          rings.forEach((r, i) => {
            if (vanishing[i]) {
              // Guarded drop (see vanishRescuePossible): a
              // possible step edge prices the offset-0 bound
              // instead of zeroing a loop that may fly.
              const loopBb = plausibleRecordBox(r.bbox_mm)
                ? r.bbox_mm
                : mergedVanishBb;
              if (
                plausibleRecordPerim(r.perim_mm) &&
                vanishRescuePossible(loopBb, r.perim_mm, r.shrink)
              ) {
                const bound =
                  r.perim_mm + Math.min(Math.max(0, -r.shrink), 100) * toolR;
                flatLen += bound;
                enteredMain += 1;
                rescuedVanish.push({ index: i, bound });
              }
              return;
            }
            flatLen += Math.max(
              0,
              plausibleTrimEvents(r.trim_events, r.perim_mm)
                ? loopContourLen(r.perim_mm, r.shrink, toolR, r.trim_events, r.tip_arcs)
                : r.perim_mm -
                  trimmedShrinkFactor(r.shrink, r.perim_mm, toolR, true) * toolR,
            );
            enteredMain += 1;
          });
        }
      }
    }
  }
  // Feed length: the flat revolution plus the helical descent's
  // true 3D length — per loop hypot(contour, depth) (exact for
  // one loop, the minimal case: hypot(70.6, 8) + 70.6 =
  // 141.652 mm flown). Per-loop contours when the est carries
  // them (v426helicalunequalfinish, helicalunequal §4.2):
  // hypot is convex in contour, so even-splitting the merged
  // contour under-prices unequal loops (10+190 at depth 8 fly
  // 202.975 mm helical, even split 200.639). loop_rings
  // (classifier-emitted per pocket outline / through-cut wire,
  // merge-concatenated) prices contour_i exactly —
  // pocket/through-cut perim_i - shrinkFactor(shrink_i)*toolR
  // (a hairpin shrink_i prices Steiner for that loop only, the
  // merged contourPerim flat term keeps its all-Steiner
  // fallback), outer perim_i + (contourPerim - perim)/contours
  // (equal outward-factor share; the per-loop factor is not
  // carried — v426outerperloopfactor decision, the estFinish
  // twin of estProfile's v426helicalouterfactor pin: exact
  // only when the per-loop factors F_i are equal, synthetic
  // bound 0.041872 s at F = 0/2*pi, perim_i 10/190, EM6.35,
  // depth 8 — 0.079248 s for the record-less merged form's
  // even split — but no producer emits a multi-loop outer
  // profile: PROFILE_THRU is one silhouette wire per part,
  // loop_count 1, no loop_rings/loops (16/16 stored bench
  // PROFILE_THRU layers), the planner's only estFinish
  // caller splits pocket entries only, and a scalar F_i
  // would still miss that loop's d-windowed kink excess,
  // notch trim correction, and per-loop 2*pi cap. Pinned in
  // est_finish_outer_perloop_factor.test.ts; revisit if a
  // producer ever emits loop_count > 1 outer or loop_rings
  // on one, or the planner prices profile finishes,
  // carrying per-loop descriptors then). Records price only
  // when complete and consistent
  // (length == contours > 1, perim/shrink sums match the merged
  // est within 3 dp rounding — the estProfile guard); without
  // them, loops[].perimeter_mm prices the same sum with the
  // equal offset share, and with neither the even split stands.
  // A contour_i <= 0 loop is one the generator skips: it
  // contributes no helical length (the flat/entry bundle is
  // unchanged, the estProfile precedent). So is a collapse-
  // proven vanishing loop (v426helicalvanishpartial,
  // helicalvanishfinish §4.1): contour_i <= 0 is not the skip
  // proof — a 6x20 loop reads contour 26.6 > 0 yet its inward
  // offset at toolR forms no ring (collapse_mm 3.0 <= toolR,
  // the estPocket ringfit test, filled-notch exception), so
  // buildPocket flies no helical descent for it either. On
  // consistent pocket/through-cut records such a loop prices
  // no hypot, single-loop form included; absent/NaN/negative/
  // huge collapse, a filled notch, malformed notches, and
  // outer profiles (outward contour never vanishes) price as
  // today. The flat/entry half is v426helicalvanishfinish —
  // its enteredMain=0 all-vanishing form zeroes the whole
  // feed term, composing with (never resurrecting) this skip.
  // contourPerim > 0 guards the whole term, so a degenerate
  // layer and a clipped parent (contourPerim zeroed above)
  // price no helical length.
  let helicalLen = 0;
  let loopContours: number[] | null = null;
  let vanishing: boolean[] | null = null;
  if (contourPerim > 0) {
    const tol = 0.0015 * contours + 0.001; // 3 dp rounding per record + merged
    const rings = e.loop_rings;
    if (contours >= 1 && Array.isArray(rings) && rings.length === contours && rings.every((r) => r !== null && typeof r === "object")) {
      const perimSum = rings.reduce((s, r) => s + r.perim_mm, 0);
      const shrinkSum = rings.reduce((s, r) => s + r.shrink, 0);
      const consistent =
        rings.every(
          (r) =>
            r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
            Number.isFinite(r.shrink) && r.shrink >= 0,
        ) &&
        Math.abs(perimSum - perim) <= tol &&
        (e.shrink === undefined ||
          (Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol));
      if (consistent) {
        if (contours > 1) {
          loopContours = rings.map((r) =>
            layer.operation === "pocket" || isThroughCut(layer)
              ? loopContourLen(r.perim_mm, r.shrink, toolR, r.trim_events, r.tip_arcs)
              : r.perim_mm + (contourPerim - perim) / contours,
          );
        }
        if (layer.operation === "pocket" || isThroughCut(layer)) {
          vanishing = rings.map((r) =>
            vanishingProven(r.collapse_mm, r.notches, toolR) &&
            !bandFormsAt(r.collapse_bands_mm, toolR) &&
            !(plausibleTrimEvents(r.trim_events, r.perim_mm) &&
              trimContourLen(r.perim_mm, r.shrink, toolR, r.trim_events) > 0),
          );
        }
      }
    }
    if (
      loopContours === null && contours > 1 && Array.isArray(e.loops) &&
      e.loops.length === contours &&
      e.loops.every((l) => l !== null && typeof l === "object")
    ) {
      const perimSum = e.loops.reduce((s, l) => s + l.perimeter_mm, 0);
      if (
        e.loops.every((l) => l.perimeter_mm > 0 && Number.isFinite(l.perimeter_mm)) &&
        Math.abs(perimSum - perim) <= tol
      ) {
        loopContours = e.loops.map((l) => l.perimeter_mm + (contourPerim - perim) / contours);
      }
    }
    if (loopContours !== null) {
      loopContours.forEach((c, i) => {
        if (c > 0 && !(vanishing?.[i] ?? false)) {
          helicalLen += Math.hypot(c, depth);
        }
      });
    } else if (!(contours === 1 && (vanishing?.[0] ?? false))) {
      helicalLen = contours * Math.hypot(contourPerim / contours, depth);
    }
  }
  // Rescued vanishing loops (v426vanishstepedge): the helical
  // share above priced the uniform-offset contour (or nothing,
  // contour_i <= 0 / contourPerim <= 0); the step ring's
  // helical length is bounded by hypot(bound, depth) instead.
  for (const rescued of rescuedVanish) {
    const share = vanishing?.[rescued.index]
      ? 0
      : loopContours !== null
        ? (loopContours[rescued.index]! > 0
          ? Math.hypot(loopContours[rescued.index]!, depth)
          : 0)
        : contourPerim > 0 && contours === 1
          ? 0
          : contourPerim > 0
            ? Math.hypot(contourPerim / contours, depth)
            : 0;
    helicalLen += Math.hypot(rescued.bound, depth) - share;
  }
  const feedLen = enteredMain === 0 ? 0 : flatLen + helicalLen;
  let total = feedLen / feed;
  // Island finish contours (pocket only — a profile finish
  // flies none): each island record's contour is its perimeter
  // offset outward by the tool radius, islandContourLen
  // (perim + F*toolR, F = 2*pi convex; null past the notch
  // pinch, where the generator skips it whole), flown
  // helical + flat and entered from clearance like a loop.
  // Records with no usable perimeter price nothing (an
  // island_count without records cannot be priced, never
  // invented); every usable record is priced, as the generator
  // flies every island contour — except an island attributed
  // to a clipped loop, which the generator skips with it.
  let entered = enteredMain;
  if (layer.operation === "pocket") {
    for (const [ii, isl] of (e.islands ?? []).entries()) {
      if (clippedIslands.has(ii)) continue;
      if (!plausibleRecordPerim(isl.perim_mm) || !islandPerimConsistent(isl)) continue;
      const islContour = islandContourLen(isl, toolR);
      if (islContour === null) continue; // vanished: no contour, no entry
      total += (islContour + Math.hypot(islContour, depth)) / feed;
      entered += 1;
    }
    // Child-pocket outer contours (pocket only): each child
    // record's wall contour is its perimeter offset inward by
    // the tool radius, perimeter - shrink*toolR (exact: the
    // inward offset trims sharp corners by the record's
    // shrink — the form estPocketIsland prices its ring sets
    // with), flown helical + flat and entered from clearance
    // like a loop. A child whose collapse distance is at or
    // below the tool radius forms no ring at the wall offset
    // — the generator skips it (tool_too_large) — so it
    // prices nothing, whatever its shrink contour reads
    // (v426steinerchild: rect 6x6 / hairpin / rect 6x20
    // children priced 1.394 / 4.073 / 2.773 s of contour the
    // generator never flies). The sliver band just above
    // toolR stays priced (v426steinersliver decision pin):
    // the generator's skip there is a single exact-degeneracy
    // point, non-monotonic in collapse_mm — tri 10.99
    // (collapse 3.190) and 11.01 (3.196) fly, tri 11.00
    // (3.193) skips; rect 6.34 (3.196) and 6.36 (3.206) fly,
    // rect 6.35 = tool dia (3.201) skips — so no widened
    // threshold separates flown from skipped, and widening
    // to toolR + 0.05 would under-price every flown band
    // child by the same entry term. The bound is one entry
    // term (+ Steiner contour when shrink vanishes) at
    // collapse in (toolR, toolR + ~0.03]: 1.227 s tri /
    // 1.464 s rect at depth 8, pinned in
    // est_finish_child_outer.test.ts. Absent/non-finite collapse
    // (stored records predating the field) is no signal and
    // prices as before. A degenerate shrink (non-finite, or a
    // generator never flies). The exception is a filled
    // notch (v426fillednotchchild): a slot narrower than the
    // tool is filled before offsetting, so the filled
    // outline forms a contour where the raw collapse is
    // at/below toolR — the contour priced is then the filled
    // outline's (filled perimeter - shrink*toolR; the shrink
    // is filling-invariant), as it is for a forming filled
    // child whose raw contour overstates the flown one.
    // hairpin outline whose shrink swallows the contour)
    // falls back to the Steiner contour, never a negative
    // price — for a forming hairpin that under-prices
    // (spike-body Steiner 87.852 vs flown flat 104.88,
    // decision pin in est_finish_child_outer.test.ts); a
    // child too small to form a contour at all prices
    // prices as before. The contour length itself is
    // childContourLength: linear shrink, Steiner when
    // degenerate, and the classifier's arc factor for a
    // forming hairpin past its flip radius (spike-body
    // 104.88 flown vs Steiner 87.852 — v426hairpinsteiner);
    // a child too small to form a contour at all prices
    // nothing, as the generator's offset vanishes and no
    // wall contour is flown. Records with no usable
    // perimeter price nothing (never invented); every usable
    // record is priced, as the generator flies every child
    // outer loop — except a child loop clipped by its own
    // island, skipped whole with its islands above.
    for (const [ci, child] of (e.child_outers ?? []).entries()) {
      if (clippedLoops.has(ci + 1)) continue;
      if (!plausibleRecordPerim(child.perimeter_mm)) continue;
      const filledChild = childFilledPerim(child, toolR);
      if (
        !filledChild.filled &&
        plausibleCollapse(child.collapse_mm) &&
        child.collapse_mm <= toolR &&
        !bandFormsAt(child.collapse_bands_mm, toolR)
      ) {
        const bound = childVanishBound(child);
        if (bound === null) continue;
        total += (bound + Math.hypot(bound, depth)) / feed;
        entered += 1;
        continue;
      }
      const childContour = filledChild.filled
        ? filledChildContour(child, filledChild.perim, toolR)
        : childContourLength(child, toolR);
      if (!(childContour > 0)) {
        const bound = childVanishBound(child);
        if (bound === null) continue;
        total += (bound + Math.hypot(bound, depth)) / feed;
        entered += 1;
        continue;
      }
      total += (childContour + Math.hypot(childContour, depth)) / feed;
      entered += 1;
    }
  }
  // Every loop clipped (and no unattributed island priced):
  // the entry flies nothing, approach terms included.
  if (entered === 0) return 0;
  total += (entered * gap) / plunge; // air feed-down per contour
  // approach rapids: the first from clearance (horizontal),
  // later ones from the previous contour's bottom (diagonal,
  // mostly vertical)
  total += APPROACH_MM / RAPID_MM_S;
  total += ((entered - 1) * (gap + depth + APPROACH_MM)) / RAPID_MM_S;
  // final retract (V3.14 leftovers, item 2 — the gouge fix):
  // the generator retracts to clearance at the end of the
  // finish entry, so the next operation's first rapid does not
  // cut a diagonal from the finish depth. One vertical retract
  // per entry.
  total += (gap + depth) / RAPID_MM_S;
  return Math.max(0, total);
}

/** The sculpted-surface finish estimate (V4.15) — NOT the
 * finish-variant estFinish above (the thin wall allowance on a
 * pocket/profile). The generator emits exactly the raster
 * finishRasterToolpaths builds (one rapid in from clearance,
 * one feed down to the first tool-centre point, serpentine
 * passes with straight feed connections along the surface edge,
 * one rapid out), so this prices the SAME polylines: the feed
 * length is the passes plus the connections, and the entry /
 * exit terms mirror the generator's. The estimate and the
 * generated path cannot disagree about the pass count or length
 * — they share the raster.
 * Level-ceil audit (passeseps §4.2, v426finishvcarvelevels
 * re-audit on 19d97c2): no depth/stepdown level count here
 * either — stepdown is never read; the raster pass count is
 * finishRasterToolpaths' stepover ceil (XY passes, endpoints
 * inclusive), shared with the generator, so there is no
 * estimator-side ceil to epsilon. Hostile-grid pins (bull
 * effective stepdown, zero/hostile depth+stepdown, sd x k
 * boundaries) in est_level_ceil_audit.test.ts. */
function estFinishSurface(layer: PlanInputLayer, tool: PlanTool, st: ToolplanSettings): number {
  const surface = layer.surface;
  if (surface === undefined) return 0;
  const R = tool.dia_mm / 2;
  const raster = finishRasterToolpaths(surface, R, tool.stepover_mm);
  const feed = Math.max(tool.feed_mm_s, 0.1);
  const plunge = Math.max(tool.plunge_mm_s, 0.1);
  // Feed length: every pass polyline, plus the straight feed
  // connection from each pass's end to the next pass's start.
  let feedLen = 0;
  let prevEnd: { x: number; y: number; z: number } | null = null;
  for (const pass of raster.passes) {
    for (let i = 1; i < pass.length; i++) {
      const a = pass[i - 1]!;
      const b = pass[i]!;
      feedLen += Math.sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2);
    }
    if (prevEnd !== null) {
      const s = pass[0]!;
      feedLen += Math.sqrt((s.x - prevEnd.x) ** 2 + (s.y - prevEnd.y) ** 2 + (s.z - prevEnd.z) ** 2);
    }
    prevEnd = pass[pass.length - 1]!;
  }
  let total = feedLen / feed;
  // Entry: rapid from the previous position to clearance above
  // the first point (APPROACH_MM nominal, as estProfile), then
  // feed down from clearance to the first tool-centre point.
  // Clearance here is the planner's model (part top + the
  // clearance gap = maxZTop + 5); the generator retracts to
  // stockTop + 5, which exceeds this by the facing excess when
  // the stock is thicker than the part (2.0 mm on the dome =
  // 0.2 s on the plunge term — the feed term dominates, and the
  // same approximation is inside every other estimator).
  const gap = clearanceGapMm(layer, st);
  const zTop = st._part_z_top?.[layer.part ?? ""] ?? Math.max(...raster.passes.flat().map((p) => p.z - R));
  const clearanceZ = zTop + gap;
  const first = raster.passes[0]![0]!;
  total += APPROACH_MM / RAPID_MM_S;
  total += Math.max(0, clearanceZ - first.z) / plunge;
  // Exit: one vertical retract to clearance.
  const last = raster.passes[raster.passes.length - 1]![raster.passes[raster.passes.length - 1]!.length - 1]!;
  total += Math.max(0, clearanceZ - last.z) / RAPID_MM_S;
  return total;
}

// ---------------------------------------------------------------------
// Cut order (BRA-14, BRA-15)
// ---------------------------------------------------------------------

/** Operation rank for cut order (toolplan.py OP_RANK). The
 * finish pass runs with the pockets (rank 1): after the facing
 * has cleared the stock above the surface, before the profile
 * separates the part — and after any pocket at the same rank
 * (the manifest order breaks the tie, and the finish layer is
 * emitted after the pockets). V-carve (V4.16) sits at 1.5,
 * after pocket and before profile: the engraving runs on the
 * part top once the pockets establish it, and the profile-last
 * invariant still holds (profiles sort last by the first sort
 * key regardless). */
const OP_RANK: Record<string, number> = { facing: 0, drill: 0, pocket: 1, finish: 1, vcarve: 1.5, profile: 2 };

/** One assigned entry inside plan_tools: a layer + its tool
 * + the priced kind. _L is the source layer (tabs and the
 * estimators read it). */
export interface AssignedEntry {
  layer: string;
  operation: LayerOperation;
  tool: PlanTool;
  tool_id: string;
  kind: "endmill" | "drill" | "bore" | "rough" | "finish" | "v-bit";
  note: string;
  seconds: number;
  allowance_mm: number;
  /** Deliberate wall overcut in mm/side (B24); 0 when the tool fits. */
  overcut_mm_per_side: number;
  /** Rough-only (V4.17): the height above the layer floor the
   * rough stops at — the fillet zone for a bull-nose finish.
   * Carried onto the PlanLayer by planTools. */
  floor_stock_mm?: number;
  /** Rough-only per-loop wall allowance
   * (v426loopislandroughallow): carried onto the PlanLayer
   * when set; absent keeps plans byte-identical. */
  allowance_by_loop_mm?: number[];
  /** Outer-profile only (v426outlinethread): the FIRST
   * contour's capped level-0 lead-in length planTools
   * computed from the neighbour outlines (est.outline_segs)
   * on a placed plan — estProfile prices the per-contour
   * cap SUM (v426outlinemultiloopcap), threaded here so
   * entryExit prices the flown entry point of the first
   * contour. Absent = full ramp (pre-layout pre-plan,
   * stored/old layers, unknown neighbour, incomplete
   * anchor/outline records). Internal to planning; never
   * serialised onto the PlanLayer. */
  lead_in_mm?: number;
  /** Finish-only (v426loopislandplanner): a partial island
   * clip — the finish flies the clean loops but the clipped
   * loop keeps the rough allowance, so its effective corner
   * radius is the rough radius + allowance, not the finish
   * radius. cornerGateOk reads it; internal to planning,
   * never serialised onto the PlanLayer (the finish note
   * names the partial clip). */
  finish_partial_corner_mm?: number;
  depends_on?: string;
  depends_on_entry: number | null;
  _L: PlanInputLayer;
}

/** Dependency-aware cut order (BRA-14).
 *
 * entries carry "layer" (name), "operation", optional
 * "depends_on" (a layer NAME — the entry depends on that
 * layer being fully cut) and optional "depends_on_entry"
 * (an index into entries — a finish pass depends on its own
 * rough pass). A layer name resolves to its LAST entry: the
 * layer is done when its last pass finishes. A dependency on
 * a layer that is not in this plan (e.g. --only filtered the
 * facing pocket out) is reported, not fatal. Order:
 * dependencies first, then tool-grouped (BRA-15) — continue
 * with the current tool when possible, else start with the
 * tool that has the most work available — so tool changes are
 * minimised. Profiles are ALWAYS last: after the profile cut
 * the part hangs on its tabs, so nothing may follow it.
 * Returns [ordered entries, warnings]. Re-homed from
 * classify.ts in V4.5 — the classifier uses it for the
 * no-plan ordering; the planner uses it for every plan. */
export function orderEntries<T extends { layer: string; operation: string; depends_on?: string; depends_on_entry?: number | null }>(
  entries: T[],
  toolKey: (e: T) => string,
  partOf?: (e: T) => string | undefined,
): [T[], string[]] {
  const n = entries.length;
  // v426drillmultiplier: exact-preserving complexity prune.
  // The original pick rescanned the available pool, rebuilt
  // the tool groups, and re-derived toolKey on every pick —
  // O(n^2) with a large constant (toolKey 6878 calls at
  // n=100 with 3 tools, 223514 with the classifier's
  // distinct layer keys), paid per live candidate variant
  // in planTools, so the layer-count multiplier was
  // slots x O(L^2). This version derives tool/rank/part
  // once per entry and maintains the available groups and
  // the finishable/most-work tool choice incrementally
  // (heaps with version-stamped lazy entries), for
  // O((n + deps) log n). The pick semantics are unchanged,
  // case by case:
  //   - pool = available non-profiles, else available
  //     profiles (profiles last);
  //   - continue with lastTool when it is in the pool,
  //     taking its (rank, index)-smallest entry;
  //   - else the finishable tool (every unplaced
  //     non-profile entry of the tool is available:
  //     poolCount == unplacedNonprofCount) with the
  //     smallest available group, ties by tool name;
  //   - else the tool with the most available work, ties
  //     by tool name; within the group, (rank, index) min;
  //   - profile pool: same-tool smallest index, else
  //     (tool, index) min.
  // Characterization cases in drill_multiplier_pin.test.ts
  // and a differential fuzz against the original algorithm
  // (battery log) pin the equivalence; toolKey/partOf are
  // pure in both callers and now called once per entry.
  const tool: string[] = entries.map((e) => toolKey(e));
  const rank: number[] = entries.map((e) => OP_RANK[e.operation] ?? 99);
  const isProf: boolean[] = entries.map((e) => e.operation === "profile");
  const partArr: (string | undefined)[] = entries.map((e) => (partOf ? partOf(e) : undefined));
  const lastIdx = new Map<string, number>();
  for (let i = 0; i < n; i++) lastIdx.set(entries[i]!.layer, i);
  const deps: Set<number>[] = Array.from({ length: n }, () => new Set<number>());
  const warnings: string[] = [];
  // B16: facing first, as a hard dependency. A facing layer
  // clears the stock above a part's top; every other layer of
  // that part must run after it (a pocket/drill entry feeds down
  // to the part top through the facing excess otherwise). The
  // dependency is implicit — the classifier does not set it
  // (depends_on is single-valued and already carries the parent
  // pocket / facing pocket) — and it composes with the explicit
  // deps (deps is a set). A facing layer absent from this entry
  // list (e.g. --only filtered it out) adds nothing, silently:
  // the subset is the user's choice. (toolplan.py:906-935.)
  // partOf names the owning part; without it all entries are
  // one part (the classifier's no-plan ordering).
  const facingIdx = new Map<string | undefined, number>();
  for (let i = 0; i < n; i++) {
    if (entries[i]!.operation === "facing") facingIdx.set(partArr[i], i);
  }
  for (let i = 0; i < n; i++) {
    const e = entries[i]!;
    const d = e.depends_on;
    if (d) {
      if (lastIdx.has(d) && lastIdx.get(d) !== i) {
        deps[i]!.add(lastIdx.get(d)!);
      } else if (!lastIdx.has(d)) {
        warnings.push(
          `${e.layer} depends on ${d}, which is not in this plan (facing cut missing — run without --only?)`,
        );
      }
    }
    const j = e.depends_on_entry;
    if (j !== undefined && j !== null && j >= 0 && j < n && j !== i) deps[i]!.add(j);
    if (e.operation !== "facing") {
      const f = facingIdx.get(partArr[i]);
      if (f !== undefined && f !== i) deps[i]!.add(f);
    }
  }
  const indeg = deps.map((s) => s.size);
  const dependents: number[][] = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (const d of deps[i]!) dependents[d]!.push(i);
  }

  // Binary min-heap by the given comparator.
  class Heap<U> {
    private a: U[] = [];
    constructor(private cmp: (x: U, y: U) => number) {}
    get size(): number {
      return this.a.length;
    }
    peek(): U | undefined {
      return this.a[0];
    }
    push(v: U): void {
      const a = this.a;
      a.push(v);
      let i = a.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (this.cmp(a[i]!, a[p]!) >= 0) break;
        [a[i], a[p]] = [a[p]!, a[i]!];
        i = p;
      }
    }
    pop(): U | undefined {
      const a = this.a;
      const top = a[0];
      const last = a.pop();
      if (a.length > 0 && last !== undefined) {
        a[0] = last;
        let i = 0;
        for (;;) {
          const l = 2 * i + 1;
          const r = l + 1;
          let m = i;
          if (l < a.length && this.cmp(a[l]!, a[m]!) < 0) m = l;
          if (r < a.length && this.cmp(a[r]!, a[m]!) < 0) m = r;
          if (m === i) break;
          [a[i], a[m]] = [a[m]!, a[i]!];
          i = m;
        }
      }
      return top;
    }
  }

  interface ToolState {
    /** Available non-profile entries of this tool (the pool group). */
    pool: number;
    /** Unplaced non-profile entries of this tool. */
    unplaced: number;
    /** Bumped on every pool/unplaced change; stale heap entries carry an old version. */
    ver: number;
    /** Available non-profile indices, min by (rank, index). */
    group: Heap<number>;
    /** Available profile indices, min by index. */
    profGroup: Heap<number>;
  }
  const states = new Map<string, ToolState>();
  const stateOf = (tk: string): ToolState => {
    let st = states.get(tk);
    if (st === undefined) {
      st = {
        pool: 0,
        unplaced: 0,
        ver: 0,
        group: new Heap<number>((a, b) => rank[a]! - rank[b]! || a - b),
        profGroup: new Heap<number>((a, b) => a - b),
      };
      states.set(tk, st);
    }
    return st;
  };
  for (let i = 0; i < n; i++) {
    if (!isProf[i]) stateOf(tool[i]!).unplaced += 1;
  }
  // Tool-choice heaps: finishable tools by (group size, name)
  // ascending; all pooled tools by group size descending,
  // ties by name. Entries are version-stamped and validated
  // lazily at peek; every pool/unplaced change pushes a
  // fresh entry, so a tool becoming finishable (only via a
  // pool/unplaced change) always has a live entry.
  interface ChoiceEntry {
    count: number;
    tool: string;
    ver: number;
  }
  const byName = (a: ChoiceEntry, b: ChoiceEntry): number =>
    a.tool < b.tool ? -1 : a.tool > b.tool ? 1 : 0;
  const finHeap = new Heap<ChoiceEntry>((a, b) => a.count - b.count || byName(a, b));
  const maxHeap = new Heap<ChoiceEntry>((a, b) => b.count - a.count || byName(a, b));
  const bumpPush = (tk: string): void => {
    const st = stateOf(tk);
    st.ver += 1;
    if (st.pool > 0) {
      const entry = { count: st.pool, tool: tk, ver: st.ver };
      finHeap.push(entry);
      maxHeap.push(entry);
    }
  };
  const peekChoice = (heap: Heap<ChoiceEntry>, finishableOnly: boolean): string | null => {
    for (;;) {
      const top = heap.peek();
      if (top === undefined) return null;
      const st = stateOf(top.tool);
      if (
        top.ver === st.ver &&
        st.pool > 0 &&
        (!finishableOnly || st.pool === st.unplaced)
      ) {
        return top.tool;
      }
      heap.pop();
    }
  };
  // Available profiles globally, min by (tool, index); stale
  // entries (picked via their tool group) are skipped by the
  // placed check.
  const profGlobal = new Heap<number>((a, b) =>
    tool[a]! < tool[b]! ? -1 : tool[a]! > tool[b]! ? 1 : a - b,
  );
  let availNonprof = 0;
  let availProf = 0;
  const addAvail = (i: number): void => {
    const st = stateOf(tool[i]!);
    if (isProf[i]) {
      st.profGroup.push(i);
      profGlobal.push(i);
      availProf += 1;
    } else {
      st.group.push(i);
      st.pool += 1;
      availNonprof += 1;
      bumpPush(tool[i]!);
    }
  };
  for (let i = 0; i < n; i++) {
    if (indeg[i] === 0) addAvail(i);
  }

  const orderedIdx: number[] = [];
  const placed: boolean[] = new Array(n).fill(false);
  let lastTool: string | null = null;
  while (orderedIdx.length < n) {
    if (availNonprof === 0 && availProf === 0) break;
    let i: number;
    if (availNonprof > 0) {
      const tk =
        lastTool !== null && stateOf(lastTool).pool > 0
          ? lastTool
          : (peekChoice(finHeap, true) ?? peekChoice(maxHeap, false))!;
      const st = stateOf(tk);
      i = st.group.pop()!;
      st.pool -= 1;
      st.unplaced -= 1;
      availNonprof -= 1;
      bumpPush(tk);
    } else if (lastTool !== null && stateOf(lastTool).profGroup.size > 0) {
      i = stateOf(lastTool).profGroup.pop()!;
      availProf -= 1;
    } else {
      // (tool, index) min among available profiles; that
      // entry is also its tool group's index-min.
      let g = profGlobal.pop()!;
      while (placed[g]) g = profGlobal.pop()!;
      i = stateOf(tool[g]!).profGroup.pop()!;
      availProf -= 1;
    }
    orderedIdx.push(i);
    placed[i] = true;
    lastTool = tool[i]!;
    for (const j of dependents[i]!) {
      indeg[j]! -= 1;
      if (indeg[j] === 0) addAvail(j);
    }
  }
  const ordered: T[] = orderedIdx.map((i) => entries[i]!);
  if (ordered.length < n) {
    warnings.push("dependency cycle in cut order — fell back to key order");
    const restIdx: number[] = [];
    for (let i = 0; i < n; i++) if (!placed[i]) restIdx.push(i);
    // Key order: (profile-last, rank, tool, index) — the
    // original sorted the rest entries by this key via
    // entries.indexOf, which is the index for distinct
    // entry objects and order-preserving for duplicates.
    restIdx.sort(
      (a, b) =>
        Number(isProf[a]) - Number(isProf[b]) ||
        rank[a]! - rank[b]! ||
        (tool[a]! < tool[b]! ? -1 : tool[a]! > tool[b]! ? 1 : 0) ||
        a - b,
    );
    for (const i of restIdx) ordered.push(entries[i]!);
  }
  // Profile-last invariant, enforced even if the sort ever slips.
  const prof = ordered.filter((e) => e.operation === "profile");
  const rest = ordered.filter((e) => e.operation !== "profile");
  return [rest.concat(prof), warnings];
}

/** E3 travel (V4.24 slice 7 + the E3 entry/exit redesign,
 * V3 E3 port — toolplan.py _entry_pos / _order_travel_mm /
 * _first_approach_count / _build_candidate): the inter-entry
 * travel of a plan, priced net of the nominal first-approach
 * already charged per entry.
 *
 * The travel is exit-to-entry jumps between consecutive
 * MOVING positioned entries in the plan's cut order: each
 * entry's [entry, exit] comes from entryExit (below), and the
 * jump into an entry starts at the previous entry's EXIT, not
 * at a shared centroid. The first entry's jump is 0 (the tool
 * starts parked above it — the motion-model convention,
 * confirmed in V4's generator: op 0's first rapid is
 * 0-length). Unpositioned entries are skipped — the jump goes
 * from the last positioned entry to the next positioned one.
 * Zero-second entries generate no motion (their estimator
 * priced 0 — e.g. a pocket whose tool is too large for every
 * level) and are skipped in BOTH the travel and the approach
 * count: the jump goes from the last moving entry's exit
 * straight to the next moving entry's entry.
 *
 * firstApproachCount is ONE per approach-carrying MOVING
 * POSITIONED entry: kind "finish", or operation pocket /
 * profile / facing — their estimators charge one nominal 10 mm
 * approach per level per loop, and the first level's first
 * loop IS the entry's first rapid-in. V4 extension: operation
 * "finish" (the sculpted-surface finish) counts too —
 * estFinishSurface charges exactly one APPROACH_MM. Drill /
 * bore entries charge inter-hole traverses exactly and no
 * approach; v-carve charges no approach (estVCarve prices its
 * flat entries itself). A split through-cut entry counts ONE,
 * not one per tool group: the travel measures a single jump
 * into the entry (its first group's first-in).
 *
 * The level-1+ horizontal spans are WITHIN-layer — E3 travel
 * never sees them, and the netting never touches them, so
 * pricing the span (V4.23) does NOT double-count E3 travel.
 * The layer-level terms (estProfile's path/ret, estPocket's
 * rapids, the F12 vcarve_entry_mm chain) are WITHIN-entry;
 * E3 is BETWEEN-entry — the two never overlap. These are pure
 * functions of the ordered entry list.
 *
 * Design stress-test (derived fresh, V4.24 E3 redesign):
 * - Assumes: the classifier's anchors match the generator's
 *   entry/exit points (validated first-hand on the kookabus
 *   corpus: per-entry jump errors <= 2.95 mm, the through-cut
 *   pair -0.49 mm, total +6.78 mm = +0.14 s over 15 jumps);
 *   the layout translation shifts the anchors into sheet
 *   frame (loops[].start_mm, loop_rings[].start_mm); the
 *   facing raster Ys mirror the generator's (facing-edgeYs:
 *   0 mismatches on 13 layers).
 * - Costs: the priced travel rises where the centroid proxy
 *   under-priced (kookabus +2.7 s: travel +134.7 mm, measured
 *   fresh on the rebased branch; the approach count stays 14 —
 *   the D49 skip removes one and the positioned through-cut
 *   adds one); the parity manifests gain fields (re-baseline).
 * - Weakens: entries without anchors fall back to the centroid
 *   (finish layers, real vcarve layers) — no worse than
 *   before for them, but a plan whose winner depends on an
 *   unanchored entry's travel is ranked on a mix of anchored
 *   and centroid jumps. V4.26 exitanchor: the pocket exit is
 *   the innermost ring's start (march along the offset
 *   direction v) and pocket/facing/through-cut entries price
 *   the miter point start - d*v; fix-up facings inherit the
 *   profile's facing anchor. V4.26 facingexitchord: the
 *   facing exit is the flown last raster run end
 *   (facingRasterEnds replicates facingRaster over the
 *   classifier's facing_outlines_mm; old estimates keep the
 *   chord/parity price). V4.26 facingarcstart: the facing
 *   entry is the flown contour-pass start
 *   (facingContourStart replicates buildFacing's
 *   offsetLoop(outer, -toolR, round join) over the same
 *   outlines; start - toolR*v missed the seam by up to
 *   3.175 mm at a reentrant/arc seam). The lead-in cap
 *   (container P01 profile entry 7.700 mm) is priced since
 *   v426outlinethread: outline_segs in est, capped length
 *   threaded to entryExit + estProfile on placed plans.
 *   Still filed: the profile farthest tie-break (exit error
 *   44-148 mm when it picks the wrong corner —
 *   machined/eight P04/kookabus P01+P02, measured Dec 9) and
 *   filled-pocket run ends (T24 D18.80 entry 141.619 mm).
 * - Depends on: the classifier emitting the anchors
 *   (profileFarthestMm, loopStartOutwardMm, the facing
 *   start/outward); the layout translating the point fields;
 *   the fixture script emitting vcarve entry_mm/exit_mm;
 *   estFacing's line set (facingLineYs) staying in step with
 *   facingRaster.
 * - Affects: every plan's travel_mm / travel_priced_seconds
 *   (all five jobs move); the T19/T24 pins; the parity
 *   manifests (re-baseline); plan ranking where the travel
 *   differs by tool (the anchor depends on the tool diameter
 *   — the centroid proxy did not). */
export type E3Entry = Pick<
  AssignedEntry,
  "operation" | "kind" | "tool" | "seconds" | "allowance_mm" | "overcut_mm_per_side" | "lead_in_mm" | "_L"
>;

export function entryPos(e: Pick<AssignedEntry, "operation" | "kind" | "_L">): [number, number] | null {
  const bb = e._L.est.bbox_mm;
  // Implausible bbox (v426swingdmaxnan): no centroid — a
  // NaN/Infinity side must not poison travel pricing.
  if (plausibleBbox(bb)) return [(bb[0] + bb[2]) / 2.0, (bb[1] + bb[3]) / 2.0];
  const centres = e._L.centres ?? [];
  if (centres.length > 0) {
    return [
      centres.reduce((s, c) => s + c[0], 0) / centres.length,
      centres.reduce((s, c) => s + c[1], 0) / centres.length,
    ];
  }
  return null;
}

/** The flown facing raster ends (V4.26 facingexitchord): a
 * verbatim replication of the generator's facingRaster
 * (toolpaths.ts) over the classifier's facing_outlines_mm,
 * returning the first run start (first raster-bearing
 * outer, first line, left end — direction starts
 * left->right) and the last run end (last raster-bearing
 * outer, last line, right end when its line count is odd,
 * left when even — direction resets per outer). Only lines
 * with runs exist: grid + boundary + horizontal-edge inset
 * candidates whose runsAt is non-empty, so empty candidate
 * lines flip neither parity nor yLast (the eight P04
 * residual: chord short AND parity flipped, 24.990 mm).
 * Run ends snap outward to the keep() boundary (inside the
 * outline, dist to wall >= toolR - 0.01 — the 0.010 mm
 * rect-facing residual). Null when no outer has a raster
 * line (the contour end is the exit then). Cached per est
 * object + tool: entryExit runs per candidate plan, the
 * replication is per (layer, tool) — the est objects are
 * shared across candidates, and a translated/cloned est is
 * a new cache key, never a stale hit. The cache also carries
 * the flown line/run counts AND raster cutting length
 * summed per outer (linecount + perouterentry +
 * rasterexactlen union; well-formed guard covers all). */
type FacingRasterReplication = {
  first: [number, number] | null;
  last: [number, number] | null;
  lineCount: number;
  rasterLen: number;
  runCount: number;
  connectPasses: number;
  connectLen: number;
};
const facingEndsCache = new WeakMap<
  object,
  Map<string, FacingRasterReplication>
>();

/** Well-formed facing_outlines_mm: every seg tuple a finite
 * line (kind 0, >= 5 numbers) or arc (kind 1, >= 7 numbers,
 * r > 0), inside the sheet caps the record guards use
 * (|coord| <= 1e6, outline span <= 10000 per axis — the
 * descriptorsanitize/plausibleRecordBox mirror,
 * v426nestedscalarcensus: finiteness alone let a 1e9-span
 * outline unbound facingRasterReplication's runsAt scan and a
 * huge-coord seg under-price the facing). Total segs capped
 * at 10000 (the classifier emits line/arc outlines only; a
 * poly wire nulls the field). An empty outline is well-formed
 * (zero counts); an empty list is the caller's no-outlines
 * case. Bogus outlines price the absent-outlines form. */
function facingOutlinesWellFormed(
  outlines: NonNullable<PlanInputLayer["est"]["facing_outlines_mm"]>,
): boolean {
  if (!Array.isArray(outlines)) return false;
  let segs = 0;
  for (const outline of outlines) {
    if (!Array.isArray(outline)) return false;
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const s of outline) {
      if (!Array.isArray(s)) return false;
      if (++segs > 10000) return false;
      if (s[0] === 0) {
        if (s.length < 5 || !s.slice(0, 5).every((v) => Number.isFinite(v))) return false;
        if (Math.max(Math.abs(s[1]!), Math.abs(s[2]!), Math.abs(s[3]!), Math.abs(s[4]!)) > 1e6) return false;
        x0 = Math.min(x0, s[1]!, s[3]!); x1 = Math.max(x1, s[1]!, s[3]!);
        y0 = Math.min(y0, s[2]!, s[4]!); y1 = Math.max(y1, s[2]!, s[4]!);
      } else if (s[0] === 1) {
        if (
          s.length < 7 ||
          !s.slice(0, 7).every((v) => Number.isFinite(v)) ||
          !(s[3]! > 0)
        )
          return false;
        if (Math.max(Math.abs(s[1]!), Math.abs(s[2]!), s[3]!) > 1e6) return false;
        x0 = Math.min(x0, s[1]! - s[3]!); x1 = Math.max(x1, s[1]! + s[3]!);
        y0 = Math.min(y0, s[2]! - s[3]!); y1 = Math.max(y1, s[2]! + s[3]!);
      } else return false;
    }
    if (outline.length > 0 && (x1 - x0 > 10000 || y1 - y0 > 10000)) return false;
  }
  return true;
}

function facingRasterReplication(
  est: PlanInputLayer["est"],
  toolR: number,
  stepover: number,
): FacingRasterReplication | null {
  const outlines = est.facing_outlines_mm;
  if (!Array.isArray(outlines) || outlines.length === 0) return null;
  // Hostile tool/stepover (v426facingngridceil): same guard as
  // facingLineYs — stepover <= 0 makes the grid loop below
  // non-terminating. Null keeps the caller's candidate
  // fallback, which the facingLineYs guard prices at no lines.
  if (!Number.isFinite(toolR) || toolR < 0) return null;
  if (!Number.isFinite(stepover) || stepover <= 0) return null;
  const key = `${toolR}|${stepover}`;
  let perEst = facingEndsCache.get(est);
  if (perEst === undefined) {
    perEst = new Map();
    facingEndsCache.set(est, perEst);
  }
  const hit = perEst.get(key);
  if (hit !== undefined) return hit;
  if (!facingOutlinesWellFormed(outlines)) return null;
  let first: [number, number] | null = null;
  let last: [number, number] | null = null;
  let lineCount = 0;
  let rasterLen = 0;
  let runCount = 0;
  let connectPasses = 0;
  let connectLen = 0;
  for (const outline of outlines) {
    const segs: Seg[] = outline.map((s) =>
      s[0] === 0
        ? { kind: "line", p1: { x: s[1], y: s[2] }, p2: { x: s[3], y: s[4] } }
        : {
            kind: "arc",
            c: { x: s[1], y: s[2] },
            r: s[3],
            a0: s[4],
            a1: s[5],
            ccw: s[6] === 1,
          },
    );
    const loop = { layer: "FACING", segs, closed: true };
    const pts = loopPoints(loop);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
      y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
    }
    // Hostile outline/stepover (v426facingngridceil): a huge
    // outline height or tiny stepover unbounds the grid loop;
    // no legit call (h <= 10000, stepover >= 0.1 clamped)
    // exceeds 100000 grid lines. Null = candidate fallback.
    if (!Number.isFinite(y1 - y0) || (y1 - y0) / stepover > 100_000)
      return null;
    const keep = (x: number, y: number): boolean => {
      const p = { x, y };
      if (!pointInLoop(p, pts)) return false;
      return distToLoopExact(p, loop) >= toolR - 0.01;
    };
    const step = 0.5;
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
    const lines: { y: number; runs: [number, number][] }[] = [];
    const n = Math.max(0, Math.ceil((y1 - y0) / stepover));
    for (let k = 0; k <= n; k++) {
      const y = Math.min(y0 + k * stepover, y1);
      const runs = runsAt(y);
      if (runs.length) lines.push({ y, runs });
    }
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
    const edgeYs = new Set<number>();
    for (const s of segs) {
      if (s.kind !== "line") continue;
      if (Math.abs(s.p1.y - s.p2.y) < 1e-9) edgeYs.add(Math.round(s.p1.y * 1e6) / 1e6);
    }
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
    // Connect-feed term (V4.26 facingconnectfeed): replicate
    // buildFacing's traversal — contour end (closed contour:
    // end == segStart), then zigzag runs, connectSafe verbatim
    // (outer-only; island-clipped raster is the facingisland
    // decision). Run endpoints snap to the keep() boundary
    // (clearance < toolR - 0.0095) and connectSafe samples
    // both endpoints rejecting < toolR - 0.005, so passes
    // need bbox-edge endpoints clear of the wall — only a
    // huge-radius arc (loopPoints 5° sampling insets the bbox
    // by ~0.000952r > toolR - 0.005, r >~ 1000*toolR) reaches
    // it; census 0 passes on five-job/corpus/synthetic legit
    // forms. Scoped exact: single outline, single-run lines
    // (multi-outer contour entries / multi-run re-entries are
    // the facingperouterentry residual, untouched). Hostile
    // tuples (non-finite, arc r <= 0) and a connect longer
    // than 10000 mm price no connect — never invented feed,
    // never an unbounded sample loop. The endpoint-clearance
    // pre-check is connectSafe's own endpoint sample, exact.
    if (
      outlines.length === 1 &&
      lines.length > 0 &&
      lines.every((l) => l.runs.length === 1) &&
      Number.isFinite(toolR) &&
      toolR > 0 &&
      outline.every(
        (s) =>
          s.every((v) => typeof v === "number" && Number.isFinite(v)) &&
          (s[0] === 0 || s[3]! > 0),
      )
    ) {
      const connectSafe = (
        from: { x: number; y: number },
        to: { x: number; y: number },
      ): boolean => {
        if (distToLoopExact(from, loop) < toolR - 0.005) return false;
        if (distToLoopExact(to, loop) < toolR - 0.005) return false;
        const d = Math.hypot(to.x - from.x, to.y - from.y);
        if (!(d <= 10000)) return false;
        const n = Math.max(1, Math.ceil(d / 0.5));
        for (let i = 0; i <= n; i++) {
          const p = {
            x: from.x + ((to.x - from.x) * i) / n,
            y: from.y + ((to.y - from.y) * i) / n,
          };
          if (!pointInLoop(p, pts)) return false;
          if (distToLoopExact(p, loop) < toolR - 0.005) return false;
        }
        return true;
      };
      let cur: { x: number; y: number } | null = null;
      const contour = offsetLoop(loop, -toolR, { join: "round" });
      if (contour !== null && contour.length > 0) cur = segStart(contour[0]!);
      let dir = 1;
      for (const line of lines) {
        const [rx0, rx1] = line.runs[0]!;
        const start = { x: dir === 1 ? rx0 : rx1, y: line.y };
        const end = { x: dir === 1 ? rx1 : rx0, y: line.y };
        if (cur !== null && cur.x === start.x && cur.y === start.y) {
          connectPasses++; // coincident: no entry, no feed
        } else if (cur !== null && connectSafe(cur, start)) {
          connectPasses++;
          connectLen += Math.hypot(start.x - cur.x, start.y - cur.y);
        }
        cur = end;
        dir = -dir;
      }
    }
    if (lines.length === 0) continue;
    lineCount += lines.length;
    for (const ln of lines) {
      runCount += ln.runs.length;
      for (const [a, b] of ln.runs) rasterLen += b - a;
    }
    if (first === null) {
      const f = lines[0]!;
      first = [f.runs[0]![0], f.y];
    }
    const l = lines[lines.length - 1]!;
    last =
      lines.length % 2 === 1
        ? [l.runs[l.runs.length - 1]![1], l.y]
        : [l.runs[0]![0], l.y];
  }
  const result: FacingRasterReplication = { first, last, lineCount, rasterLen, runCount, connectPasses, connectLen };
  perEst.set(key, result);
  return result;
}

export function facingRasterEnds(
  est: PlanInputLayer["est"],
  toolR: number,
  stepover: number,
): { first: [number, number]; last: [number, number] } | null {
  const rep = facingRasterReplication(est, toolR, stepover);
  if (rep === null || rep.first === null || rep.last === null) return null;
  return { first: rep.first, last: rep.last };
}

/** The flown facing raster line count (V4.26
 * facinglinecount): lines with runs, summed per outer over
 * facing_outlines_mm — the count buildFacing actually
 * flies, where the candidate facingLineYs count includes
 * empty candidates (tab/notch shapes) and collapses
 * multi-outer lines into the union-bbox set. Null when the
 * est carries no outlines (old estimate / freeform): the
 * caller keeps the candidate count byte-identical. Shares
 * the facingRasterEnds replication cache. */
export function facingFlownLineCount(
  est: PlanInputLayer["est"],
  toolR: number,
  stepover: number,
): number | null {
  const rep = facingRasterReplication(est, toolR, stepover);
  return rep === null ? null : rep.lineCount;
}

/** The flown facing raster cutting length
 * (v426facingrasterexactlen): run-length sum per outer;
 * null without outlines (caller keeps model). */
export function facingFlownRasterLength(
  est: PlanInputLayer["est"],
  toolR: number,
  stepover: number,
): number | null {
  const rep = facingRasterReplication(est, toolR, stepover);
  return rep === null ? null : rep.rasterLen;
}

/** Surviving outer contour count (V4.26 facingperouterentry):
 * buildFacing flies offsetLoop(outer, -toolR, {join:"round"})
 * per outer and enters from clearance for each that survives
 * (island contours are not in the est — facingisland decision
 * stands). Null when no outlines / bogus outline record.
 * Cached per est object + toolR, same discipline as
 * facingRasterEnds. */
const facingContourCountCache = new WeakMap<object, Map<number, number>>();

function facingFlownContourCount(
  est: PlanInputLayer["est"],
  toolR: number,
): number | null {
  const outlines = est.facing_outlines_mm;
  if (!Array.isArray(outlines) || outlines.length === 0) return null;
  let perEst = facingContourCountCache.get(est);
  if (perEst === undefined) {
    perEst = new Map();
    facingContourCountCache.set(est, perEst);
  }
  const hit = perEst.get(toolR);
  if (hit !== undefined) return hit;
  if (!facingOutlinesWellFormed(outlines)) return null;
  let contours = 0;
  for (const outline of outlines) {
    const segs: Seg[] = outline.map((s) =>
      s[0] === 0
        ? { kind: "line", p1: { x: s[1], y: s[2] }, p2: { x: s[3], y: s[4] } }
        : {
            kind: "arc",
            c: { x: s[1], y: s[2] },
            r: s[3],
            a0: s[4],
            a1: s[5],
            ccw: s[6] === 1,
          },
    );
    const off = offsetLoop({ layer: "FACING", segs, closed: true }, -toolR, {
      join: "round",
    });
    if (off !== null && off.length > 0) contours++;
  }
  perEst.set(toolR, contours);
  return contours;
}

/** The flown facing entry counts (V4.26 facingperouterentry):
 * raster lines and runs summed per outer over
 * facing_outlines_mm (the facingRasterEnds replication) plus
 * surviving outer contours. Every run and every contour is a
 * clearance entry in buildFacing (connectSafe refuses the
 * snapped run endpoints), so estFacing prices the delta
 * (runs - lines) + max(0, contours - hasContour) on top of
 * its line + hasContour terms (the floor: a tuple offsetLoop
 * null is not proof of a vanished generator contour). Null
 * when the est carries no outlines (old estimate / freeform)
 * or a bogus outline record: the caller keeps the candidate
 * price byte-identical. */
export function facingFlownEntries(
  est: PlanInputLayer["est"],
  toolR: number,
  stepover: number,
): { lines: number; runs: number; contours: number } | null {
  const rep = facingRasterReplication(est, toolR, stepover);
  if (rep === null) return null;
  const contours = facingFlownContourCount(est, toolR);
  if (contours === null) return null;
  return { lines: rep.lineCount, runs: rep.runCount, contours };
}

/** The flown facing connect-feed term (V4.26
 * facingconnectfeed): buildFacing feeds at depth between
 * runs when connectSafe passes instead of retracting and
 * re-entering — passes saved entries plus the connect-feed
 * length per level, from the facingRasterEnds replication
 * traversal. Zero on every legit form (snapped run endpoints
 * sit inside connectSafe's rejection band; only a
 * huge-radius arc outline at a tiny tool passes — see the
 * replication comment). Null when the est carries no
 * outlines (old estimate / freeform): the caller keeps the
 * re-entry-per-line price byte-identical. */
export function facingConnectFeed(
  est: PlanInputLayer["est"],
  toolR: number,
  stepover: number,
): { passes: number; connectLen: number } | null {
  const rep = facingRasterReplication(est, toolR, stepover);
  return rep === null
    ? null
    : { passes: rep.connectPasses, connectLen: rep.connectLen };
}

/** The flown facing contour-pass start (V4.26
 * facingarcstart): buildFacing flies contours before the
 * raster — per outer, offsetLoop(outer, -toolR,
 * {join:"round"}), then island contours — so the first
 * flown move is the first surviving outer contour's
 * segStart. start - toolR*v (v the classifier's poly-chord
 * offset direction) misses that seam point when the start
 * lies on an arc or a reentrant vertex: eight P04 3.175 mm
 * (v [0,1], seam miter [1,1]), kookabus P02/P03
 * 0.762/0.606 mm home, machined phantom 0.210 mm. This
 * replicates the generator's offsetLoop over
 * facing_outlines_mm in outline order (the merged order).
 * Outline order == generator outer order — decision record
 * (v426facingmergedorder, census Dec 10, 2026): the
 * invariant holds by construction and no production
 * multi-outer facing exists. facingOutlinesMm returns one
 * outline or null (freeform poly); FACING is added once
 * per part over the single profile wire, multipart facing
 * layers are per-part prefixed, fixFacingLayers copies the
 * list, layout maps in order (181 corpus DXFs: 35 facing
 * layers, 0 multi-loop; stored bench jobs carry no facing
 * layers). If a future producer merges facing ests through
 * addLayer, the merge concatenation order is the DXF
 * segment-block order (same call pushes both), which is
 * assemble's first-segment order — and a poly outline
 * nulls the field / drops the merge key, so a priced
 * multi-outline est is LINE/ARC/CIRCLE only and the
 * reader's LWPOLYLINE append cannot reorder it. A
 * reordered facing (synthetic entry+exit err 100 mm at
 * 100 mm outer spacing, facing_merged_order.test.ts)
 * arrives only via a hand-edited DXF/job or a producer
 * breaking that contract; the outlines list order is the
 * explicit order record, so no order field is threaded.
 * A future multi-outer producer must emit outlines in DXF
 * loop order through the addLayer merge, or thread an
 * explicit order then and flip those pins deliberately.
 * Island contours are not in the est — decision record
 * (v426facingisland, census Dec 10, 2026): no production
 * facing bears islands. The classifier's FACING layer is
 * the single profile wire (silhouette / largest-Z-face
 * outer wire, no inner wires), fixFacingLayers appends
 * from the profile est, syncFacingDxf copies the single
 * PROFILE_THRU wire — no producer can emit a nested loop
 * on a facing layer (five-job facings: outlines=1,
 * islands=0, entry/exit err 0.000; 82 corpus DXFs: 35
 * facing layers, 0 islands). An island-bearing facing
 * arrives only via a hand-edited DXF/job, which the est
 * (written before the DXF) cannot see, or a future
 * inner-wire FACING classifier. Synthetic misprice,
 * characterised in facing_island.test.ts from the
 * generator's primitives: outer vanishes + island
 * survives prices the first raster run instead of the
 * island contour start (7.744 mm EM6.35; multi-outer
 * 96.591; no-raster exit 12.115; outer-survives and
 * island-vanishes exact). Threading a facing_islands_mm
 * field today would thread a field no producer can fill
 * — dead record, parity churn, zero production delta —
 * so outer-only pricing stands until a producer exists;
 * then thread island outlines through classifier /
 * layout / merge / fix-up all-or-nothing and price the
 * flown island contour start/end (estFacing's island
 * contour length and island-clipped raster are likewise
 * unpriced until then). Returns
 * undefined when the est carries no outlines (old estimate:
 * the caller keeps start - toolR*v byte-identical), null
 * when outlines exist but every outer contour vanishes
 * (the caller prices the first raster run start). Cached
 * per est object + toolR, same discipline as
 * facingRasterEnds. */
const facingContourCache = new WeakMap<
  object,
  Map<number, [number, number] | null>
>();

export function facingContourStart(
  est: PlanInputLayer["est"],
  toolR: number,
): [number, number] | null | undefined {
  const outlines = est.facing_outlines_mm;
  if (!Array.isArray(outlines) || outlines.length === 0) return undefined;
  // Bogus outlines are absent (v426nestedscalarcensus): this
  // consumer had no well-formed check — a null outline threw,
  // a NaN seg returned a [NaN, NaN] start. Checked before the
  // cache write so a hostile state never poisons a later legit
  // one on the same est object.
  if (!facingOutlinesWellFormed(outlines)) return undefined;
  let perEst = facingContourCache.get(est);
  if (perEst === undefined) {
    perEst = new Map();
    facingContourCache.set(est, perEst);
  }
  const hit = perEst.get(toolR);
  if (hit !== undefined) return hit;
  let result: [number, number] | null = null;
  for (const outline of outlines) {
    const segs: Seg[] = outline.map((s) =>
      s[0] === 0
        ? { kind: "line", p1: { x: s[1], y: s[2] }, p2: { x: s[3], y: s[4] } }
        : {
            kind: "arc",
            c: { x: s[1], y: s[2] },
            r: s[3],
            a0: s[4],
            a1: s[5],
            ccw: s[6] === 1,
          },
    );
    const off = offsetLoop({ layer: "FACING", segs, closed: true }, -toolR, {
      join: "round",
    });
    if (off !== null && off.length > 0) {
      const p = segStart(off[0]!);
      result = [p.x, p.y];
      break;
    }
  }
  perEst.set(toolR, result);
  return result;
}

/** One entry's [entry, exit] in sheet frame (V4.24 E3
 * entry/exit redesign): the points the generator's first and
 * last moves touch. Precedence: (1) explicit est entry_mm /
 * exit_mm when present and plausible points (a producer that
 * knows the exact points sets them — the vcarve fixture, from
 * the F12 stats; real vcarve layers do not carry them yet;
 * an implausible explicit point is a stored-record hostile
 * of the anchor class below and falls through, never prices
 * travel from 1e9/NaN); (2) the per-operation anchors below;
 * (3) the centroid fallback (entryPos — entry = exit =
 * centroid). null when the entry is unpositioned (no bbox,
 * no centres, no anchors). */
export function entryExit(e: E3Entry): { entry: [number, number]; exit: [number, number] } | null {
  // Nested-record consumer guard: poison entries for
  // hostile list shapes, anchor validation below — a raw
  // start/offset 1e9 priced travel from -1e9, missing/null
  // notches threw (v426nestedconsumerguard).
  const L = guardedDescriptorLayer(e._L);
  const est = L.est;
  if (plausibleRecordPoint(est.entry_mm) && plausibleRecordPoint(est.exit_mm)) {
    return { entry: est.entry_mm, exit: est.exit_mm };
  }
  const toolR = e.tool.dia_mm / 2.0;
  const op = e.operation;
  // Drill/bore: first and last hole in the generator's centre
  // order (sorted by x, then y) — exact (0.00 mm on the corpus).
  if (op === "drill" || op === "bore") {
    const cs = sortedCentres(L);
    if (cs.length > 0) return { entry: cs[0]!, exit: cs[cs.length - 1]! };
  }
  // Through-cut: the first and last wires' contour starts —
  // start - wallOff*v (V4.26 exitanchor; the layout
  // translation shifts loops[].start_mm into sheet frame,
  // and the F6 path/ret pricing is translation-invariant).
  // wallOff is the generator's inward offset (buildProfile:
  // toolR + allowance - overcut, less the 0.01 centreline
  // nudge when an overcut applies). Old estimates without
  // offset_mm price the raw design start, as before.
  if (
    op === "profile" && Array.isArray(est.loops) && est.loops.length > 0 &&
    [est.loops[0]!, est.loops[est.loops.length - 1]!].every((r) =>
      isRecord(r) && plausibleRecordPoint(r.start_mm) &&
      (r.offset_mm === undefined || plausibleOffsetDir(r.offset_mm)))
  ) {
    const wallOff =
      toolR + e.allowance_mm - e.overcut_mm_per_side - (e.overcut_mm_per_side > 0 ? 0.01 : 0);
    const at = (r: (typeof est.loops)[number]): [number, number] => {
      const o = r.offset_mm;
      return finitePair(o)
        ? [r.start_mm[0] - wallOff * o[0], r.start_mm[1] - wallOff * o[1]]
        : r.start_mm;
    };
    return { entry: at(est.loops[0]!), exit: at(est.loops[est.loops.length - 1]!) };
  }
  // Profile: lead-in start and contour start from the
  // farthest-point anchor. exit = F + toolR*u (the contour
  // start, cap-invariant); entry = exit + leadIn*u where
  // leadIn is the capped length planTools threaded on a
  // placed plan (lead_in_mm, from the neighbour outlines in
  // est.outline_segs via the shared capLeadIn —
  // v426outlinethread, retiring the v426entryrampprice
  // decision record: census 4/16 lead-ins capped, mean abs
  // entry-travel error 0.0448 s/job, max container
  // 0.1540 s), else the full rampLen = max(2*dia, 10)
  // (buildProfile's ramp length) — stored layers carry no
  // anchor/outline, pre-layout pre-plans are gated, and the
  // bbox-rect cap is never priced. The same capped length
  // prices estProfile's lead-in term, so the entry point
  // and the ramp feed agree. A threaded length outside
  // [0, rampLen] is clamped.
  if (op === "profile" && plausibleRecordPoint(est.start_mm) && plausibleOffsetDir(est.outward_mm)) {
    const [fx, fy] = est.start_mm;
    const [ux, uy] = est.outward_mm;
    const exit: [number, number] = [fx + toolR * ux, fy + toolR * uy];
    const rampLen = Math.max(2 * e.tool.dia_mm, 10);
    const leadIn =
      e.lead_in_mm !== undefined && Number.isFinite(e.lead_in_mm)
        ? Math.max(0, Math.min(rampLen, e.lead_in_mm))
        : rampLen;
    return { entry: [exit[0] + leadIn * ux, exit[1] + leadIn * uy], exit };
  }
  // Pocket (V4.26 exitanchor): entry = the first CUTTING
  // loop's ring-0 start, start - wallOff*v (v the offset
  // direction, fac*bisector — the unit outward normal alone
  // is a toolR off at a corner start); exit = the last
  // cutting loop's INNERMOST ring start,
  // start - (wallOff + march)*v, march = (nRings-1)*pitch —
  // closed rings end where they start and ring starts march
  // inward along v, so the motion ends at the last ring's
  // start, not ring 0's (measured exit error before: up to
  // 23.903 mm, eight-parts P02; kookabus D33.00 3.304 mm).
  // nRings counts the offsets wallOff + k*pitch below the
  // loop's collapse bound — min(collapse_mm, perim/shrink):
  // collapse is the bisection upper bound on the largest
  // ring-forming offset, and perim/shrink caps a circle
  // (whose offset never goes null, collapse 9999) at its
  // radius. pitch is the generator's ring pitch: stepover,
  // capped at the bull-nose floor radius when that is
  // smaller (pocketRings). No march when the layer has
  // islands (the last item is an island contour / clipped
  // run) or the last loop is filled (its runs' ends are not
  // derivable from the est — T24 D18.80 filed); exit then
  // stays the ring-0 anchor. wallOff is the generator's
  // (toolR + allowance - overcut, less the 0.01 centreline
  // nudge when an overcut applies).
  if (op === "pocket" && est.loop_rings !== undefined && est.loop_rings.length > 0) {
    const wallOff =
      toolR + e.allowance_mm - e.overcut_mm_per_side - (e.overcut_mm_per_side > 0 ? 0.01 : 0);
    const cutting = pocketCuttingRings(L, toolR, wallOff, loopCount(L));
    const rings = cutting !== null && cutting.length > 0 ? cutting : est.loop_rings;
    const first = rings[0]!;
    const last = rings[rings.length - 1]!;
    const vOf = (r: (typeof rings)[number]) =>
      finitePair(r.offset_mm) ? r.offset_mm : finitePair(r.outward_mm) ? r.outward_mm : undefined;
    const vFirst = vOf(first);
    const vLast = vOf(last);
    if (
      plausibleRecordPoint(first.start_mm) &&
      plausibleOffsetDir(vFirst) &&
      plausibleRecordPoint(last.start_mm) &&
      plausibleOffsetDir(vLast) &&
      Array.isArray(last.notches) && last.notches.every((n) => isRecord(n))
    ) {
      let march = 0;
      const filled = ringFilled(last, toolR);
      if (islandCountOf(est) === 0 && !filled) {
        // Raised collapse (v426raisedcollapsechild, decision
        // record): on a pinched loop the pinch-guarded
        // collapse is the LAST forming band, so this march
        // can over-charge past the generator's first-null
        // sequence break — bounded by min(collapse,
        // perim/shrink), err-toward-charging; the scalar
        // stands (band-aware record refuted by census).
        // Hostile bounds never invent a march: an implausible
        // collapse / perim / shrink drops that bound (the
        // other still caps), no finite bound prices no march,
        // and nRings caps at 201 (pocketRings k <= 200).
        const collapseBound = plausibleCollapse(last.collapse_mm)
          ? last.collapse_mm
          : Infinity;
        const shrinkBound =
          typeof last.shrink === "number" && last.shrink > 0 &&
          Number.isFinite(last.shrink) &&
          plausibleRecordPerim(last.perim_mm)
            ? last.perim_mm / last.shrink
            : Infinity;
        const dMax = Math.min(collapseBound, shrinkBound);
        let pitch = Math.max(e.tool.stepover_mm, 0.1);
        const floorR = toolR - (e.tool.corner_radius_mm ?? 0);
        if (floorR > 0 && floorR < pitch) pitch = floorR;
        const nRings = Number.isFinite(dMax) && Number.isFinite(pitch)
          ? Math.min(
              201,
              Math.max(1, Math.ceil((dMax - wallOff) / pitch - 1e-9)),
            )
          : 1;
        march = (nRings - 1) * pitch;
        if (!Number.isFinite(march)) march = 0;
      }
      return {
        entry: [first.start_mm[0] - wallOff * vFirst[0], first.start_mm[1] - wallOff * vFirst[1]],
        exit: [
          last.start_mm[0] - (wallOff + march) * vLast[0],
          last.start_mm[1] - (wallOff + march) * vLast[1],
        ],
      };
    }
  }
  // Facing: the flown contour-pass start (V4.26
  // facingarcstart: facingContourStart replicates
  // buildFacing's offsetLoop over facing_outlines_mm —
  // start - toolR*v misses the seam at an arc/reentrant
  // start), else the first raster run start when every
  // outer contour vanishes. The exit is the flown last
  // raster run end (V4.26 facingexitchord): facingRasterEnds
  // replicates the generator's raster over the same
  // outlines — serpentine parity over lines that actually
  // have runs, snapped chord ends, direction reset per
  // outer. No raster line anywhere: the contour end
  // (= entry, closed). Old estimates without outlines keep
  // the exitanchor entry (start - toolR*v, v the offset
  // direction; older still, the unit outward normal), the
  // perim - 2*pi*toolR contour gate, and the chord/parity
  // exit: (xEnd, yLast) from facingLineYs, zigzag from the
  // bottom, first line left->right, last line ends left
  // when the count is even, right when odd.
  // V4.26 facingcentroidanchor: the outlines alone determine
  // the flown entry/exit, so a facing whose start/outward
  // anchor is absent or split (fix-up start-only record,
  // merged first side anchorless, hand/stored est — no fresh
  // producer emits outlines without the anchor; census in
  // facing_centroid_anchor.test.ts) prices the same
  // contour/raster points instead of the bbox centroid
  // (synthetic centroid error 43.7-81.4 mm). Outlines but no
  // contour and no raster: nothing flies, fall through to
  // the centroid phantom below, unchanged.
  // The anchor direction priced below is offset_mm ??
  // outward_mm, so that expression is the gate: a present-
  // but-implausible offset_mm (1e9/NaN priced entry
  // -3174999970/NaN off a plausible start/outward) makes the
  // facing anchorless — contour/raster when outlines price,
  // else the centroid — never the outward-priced anchor and
  // never the raw offset. Absent/null offset keeps the
  // outward fallback (the ?? semantics, as before).
  const facingDir = est.offset_mm ?? est.outward_mm;
  if (op === "facing" && !(plausibleRecordPoint(est.start_mm) && plausibleOffsetDir(facingDir))) {
    const contour = facingContourStart(est, toolR);
    if (contour !== undefined) {
      const ends = facingRasterEnds(est, toolR, Math.max(e.tool.stepover_mm, 0.1));
      const entry = contour ?? ends?.first ?? null;
      if (entry !== null) return { entry, exit: ends?.last ?? entry };
    }
  }
  if (op === "facing" && plausibleRecordPoint(est.start_mm) && plausibleOffsetDir(facingDir)) {
    const [sx, sy] = est.start_mm;
    const [ux, uy] = facingDir;
    const perim = est.perimeter_mm ?? 0;
    const stepover = Math.max(e.tool.stepover_mm, 0.1);
    const ends = facingRasterEnds(est, toolR, stepover);
    const contour = facingContourStart(est, toolR);
    if (contour !== undefined) {
      const entry = contour ?? ends?.first ?? null;
      if (entry !== null) return { entry, exit: ends?.last ?? entry };
      // Outlines but no contour and no raster: nothing
      // flies; keep the anchor point (phantom, as before).
      const anchor: [number, number] = [sx - toolR * ux, sy - toolR * uy];
      return { entry: anchor, exit: anchor };
    }
    if (perim - 2 * Math.PI * toolR > 0) {
      const entry: [number, number] = [sx - toolR * ux, sy - toolR * uy];
      if (ends !== null) return { entry, exit: ends.last };
      if (est.facing_outlines_mm !== undefined && est.facing_outlines_mm.length > 0) {
        return { entry, exit: entry };
      }
      const bb = est.bbox_mm ?? null;
      const ys = facingLineYs(bb, est.edge_ys_mm ?? [], toolR, stepover);
      if (ys.length === 0 || bb === null) return { entry, exit: entry };
      const yLast = ys[ys.length - 1]!;
      const xEnd = ys.length % 2 === 0 ? bb[0] + toolR : bb[2] - toolR;
      return { entry, exit: [xEnd, yLast] };
    }
    if (ends !== null) return { entry: ends.first, exit: ends.last };
    const bb = est.bbox_mm ?? null;
    const ys = facingLineYs(bb, est.edge_ys_mm ?? [], toolR, stepover);
    if (bb === null || ys.length === 0) return null;
    const entry: [number, number] = [bb[0] + toolR, ys[0]!];
    const yLast = ys[ys.length - 1]!;
    const xEnd = ys.length % 2 === 0 ? bb[0] + toolR : bb[2] - toolR;
    return { entry, exit: [xEnd, yLast] };
  }
  // Centroid fallback (entryPos, unchanged).
  const pos = entryPos({ ...e, _L: L });
  if (pos === null) return null;
  return { entry: pos, exit: pos };
}

export function orderTravelMm(ordered: readonly E3Entry[]): {
  travelMm: number;
  maxJumpMm: number;
  jumpsOver100Mm: number;
} {
  let total = 0.0;
  let maxJump = 0.0;
  let big = 0;
  let prevExit: [number, number] | null = null;
  for (const e of ordered) {
    if (e.seconds === 0) continue;
    const ee = entryExit(e);
    if (ee === null) continue;
    if (prevExit !== null) {
      const d = Math.hypot(ee.entry[0] - prevExit[0], ee.entry[1] - prevExit[1]);
      total += d;
      maxJump = Math.max(maxJump, d);
      if (d > 100.0) big += 1;
    }
    prevExit = ee.exit;
  }
  return { travelMm: total, maxJumpMm: maxJump, jumpsOver100Mm: big };
}

export function firstApproachCount(ordered: readonly E3Entry[]): number {
  let n = 0;
  for (const e of ordered) {
    if (e.seconds === 0) continue;
    if (entryExit(e) === null) continue;
    if (e.kind === "finish") n += 1;
    else if (e.operation === "pocket" || e.operation === "profile" || e.operation === "facing" || e.operation === "finish") n += 1;
  }
  return n;
}

/** The priced travel for one ordered entry list: the
 * entry/exit travel at rapid feed, net of one nominal
 * approach per approach-carrying moving positioned entry. */
export function pricedTravelSeconds(ordered: readonly E3Entry[]): {
  travelMm: number;
  maxJumpMm: number;
  jumpsOver100Mm: number;
  firstApproachCount: number;
  travelPricedS: number;
} {
  const t = orderTravelMm(ordered);
  const count = firstApproachCount(ordered);
  return { ...t, firstApproachCount: count, travelPricedS: t.travelMm / RAPID_MM_S - (count * APPROACH_MM) / RAPID_MM_S };
}

/** The island clip on a finish tool of this diameter on
 * this layer, or null when no recorded island clips it
 * (v426notchgap). Mirrors the generator's clip rule: the
 * outermost finish ring at wall offset toolR is clipped by
 * an island when the ring-island gap is under toolR - 0.01,
 * i.e. when the TRUE island-to-wall gap (islands[].wall_gap_mm,
 * classifier-emitted) is under dia - 0.01 — that loop's
 * finish is then skipped (finish_clipped_by_island) and a
 * selected finish prices a phantom for it. The bbox gap
 * folded into min_width cannot see this at a reentrant wall
 * (L-notch bbox gap 14 / true gap 6: EM6.35 finish priced
 * 28.600 s, flown 0), and a stored layer's min_width may
 * predate the true-gap fold, so the planner reads the field
 * directly. An absent or invalid wall_gap_mm (the layer
 * predates the field) still blocks when the island bbox
 * itself proves the clip (v426absentwallgapplanner): the
 * true gap never exceeds the bbox side gap against the
 * layer bbox — or against its attributed loop's bbox, the
 * tighter bound estFinish subtracts on — so a bbox gap in
 * (0.01, dia - 0.01) with a stale min_width selects a
 * finish priced 0 by the estimator's bbox proof and
 * clipped whole by the generator. The 0.01 floor is the
 * estimator's hairline bound (gap + thickness < 0.01
 * escapes the ring, thickness unrecorded); a degenerate /
 * outside island record, or no usable host bbox, proves
 * nothing and selects as today. Partial admission below
 * still requires a recorded wall_gap_mm on every island —
 * a bbox-proven clip refuses whole, never partial.
 * directly. An absent or invalid wall_gap_mm blocks only
 * on a proven bbox bound: host inference
 * (v426islandhostinfer, absentwallgapplanner §4.2) — an
 * unattributed island (loop_index absent) inside exactly
 * one loop_rings bbox, every ring carrying a valid bbox,
 * near that loop's internal edge (merged gap wide) proves
 * the clip against the inferred host, bbox gap in
 * (0.01, dia - 0.01) (the estimator hairline floor).
 * Recorded wall_gap_mm and bogus loop_index values never
 * infer; no-loop / overlapping / straddling / child-hosted
 * islands and missing ring bboxes select as today. The
 * The inferred-host refusal is whole-layer (partial
 * admission below reads attributed islands only).
 * directly. An absent or invalid wall_gap_mm on an
 * attributed multi-loop island reads off the bbox proof
 * instead (v426partialbboxadmit, below).
 *
 * Per-loop admission (loopislandattr §4.1,
 * v426loopislandplanner): on a merged multi-loop layer the
 * generator skips only the clipped loop and flies the
 * others, and estFinish prices that per loop
 * (v426loopislandattr attribution), so the planner refuses
 * only when EVERY loop clips. `partial` is that admission:
 * complete, consistent attribution only (the estFinish
 * subtraction guards — loop_rings per loop, perim/shrink
 * sums matching the merged est, island_count matching the
 * records, every island attributed in range with a valid
 * bbox inside its loop bbox, every loop contour forming
 * at this dia), a clipped set short of every loop, and at
 * least one clean loop whose finish ring forms (collapse
 * above toolR when recorded). An island with a recorded
 * wall_gap_mm reads clip-or-clean off it (or the bbox side
 * gap against the loop bbox — inconsistent records read
 * safe); an absent/invalid wall_gap_mm reads off the bbox
 * proof alone (v426partialbboxadmit): the true gap never
 * exceeds the bbox side gap against its loop bbox — the
 * bound estFinish subtracts on — so a side gap in
 * (0.01, dia - 0.01) proves that loop clipped, and a wide
 * or hairline (<= 0.01, the estimator bound) side gap
 * reads clean exactly as an absent wall_gap_mm selects
 * elsewhere. No usable loop bbox host, a bogus island
 * bbox, or a child-hosted absent record proves nothing
 * and refuses partial as today. Absent or bogus
 * attribution, a degenerate/collapsed clean loop, or
 * every loop clipping refuses exactly as today. A child
 * outer alone does not admit (its own island clip is
 * unmodelled, loopislandattr §4.4): all loop_rings clipped
 * refuses even when a child would fly. The clipped loop
 * keeps the rough allowance (and, for a bull-nose pair, the
 * floor fillet) — the finish note names it, never silent,
 * and the corner gate reads the rough corner for it.
 *
 * Gap 0 / hairline unattributed (recordedgapinfer §4.1,
 * v426gapzeroasym): an island with loop_index absent and
 * recorded wall_gap_mm in [0, 0.01] resolves its host by
 * unique ring-bbox containment (every ring bbox present
 * and inside the merged bbox, island inside exactly one,
 * not child-hosted) and feeds the same partial admission
 * — attributed gap 0 already admitted partial priced
 * full, unattributed refused whole though the clean loop
 * flies (rect thick touching + clean rect, EM6.35: 11
 * moves + skip). Planner-only: estFinish's hairline bound
 * still proves nothing (thickness unrecorded), so the
 * admitted finish prices full exactly as attributed,
 * never under-pricing a flown clip; the note/corner gate
 * read conservative for a thin hairline that flies both
 * loops. Any other unattributed island (recorded > 0.01,
 * absent wall_gap, bogus loop_index present) resolves
 * nothing and refuses as today — those arms are disjoint
 * sibling slices composing at stack, not forked here.
 *
 * Bogus records (v426boguswallgap): the true gap never
 * exceeds the island's bbox side gap against the layer bbox
 * (on a merged layer the loop bbox sits inside the merged
 * bbox, so the merged bound still holds), so a wall_gap_mm
 * above that bound is geometrically impossible — the
 * effective gap clamps to the bound instead of trusting the
 * overstated value and selecting a finish the generator
 * clips. On a merged layer the bound tightens to the proven
 * host ring's bbox side gap (v426boguswiderecorded,
 * bogusWideRecordedHosts — attributed, or unique ring-bbox
 * containment with loop_index absent; ambiguous complete
 * candidates clamp to the largest candidate gap and refuse
 * whole, no/missing/bogus host proof stands as today), and
 * that resolved host feeds the partial admission above
 * exactly as attribution. An island record with a
 * degenerate bbox, or one outside the layer bbox, is
 * hand-written nonsense and is refused outright, mirroring
 * the estimator. An understated
 * wall_gap_mm cannot be refuted from stored fields (a
 * reentrant face can sit anywhere inside the bbox gap) and
 * is trusted exactly as a classifier value. With no usable
 * layer bbox there is no bound to validate against and the
 * value is trusted as today; an absent wall_gap_mm
 * blocks only on the inferred-host bbox proof below.
 *
 * Reach (v426islandthicknessfield): a proven hairline
 * island (wall_reach_mm < 0.01, validated) never clips —
 * the ring passes behind it and the finish flies, so it
 * neither refuses nor counts as a clipped loop in the
 * partial admission. Proven thick / absent / bogus reach
 * refuses exactly as above. */
/** Second-channel veto on rescue admission
 * (secondchannelrecord §4.4, v426admissiongap2): a recorded
 * wall_gap2_* channel clipping at this dia refutes both
 * rescue proofs' clearance claims — the pair proof's
 * other_gap and the rect proof's other bbox gaps (a
 * reentrant second face sits inside the bbox gap) — so a
 * stored/hand record carrying it must not admit a rescued
 * finish estFinish prices 0 on the second channel. Gates
 * mirror the estimator's second-channel proof: finite gap2
 * above the 0.01 hairline floor and below dia - 0.01, not
 * narrower than the proving gap (ordering), a face
 * validating at the recorded gap (endpoints inside the
 * host bbox, segment within gap2 of the island bbox), and
 * not collinear with the proving face (same channel). No
 * face, hostile values, hairline, or a clear second
 * channel veto nothing — admission byte-identical. The
 * clip interval is not required: the estimator's face
 * guard zeroes without it when no sibling shares the
 * second face, and a second face a sibling does share is
 * already refused by other_gap today. */
function secondChannelClips(
  isl: {
    bbox_mm: [number, number, number, number];
    wall_gap_mm?: number;
    wall_gap_face_mm?: [number, number, number, number];
    wall_gap2_mm?: number;
    wall_gap2_face_mm?: [number, number, number, number];
  },
  diaMm: number,
  hostBb: [number, number, number, number] | null,
): boolean {
  const TOL = 0.011;
  const gap2 = isl.wall_gap2_mm;
  if (typeof gap2 !== "number" || !Number.isFinite(gap2)) return false;
  if (!(gap2 > 0.01 && gap2 < diaMm - 0.01 - 1e-9)) return false;
  const gap = isl.wall_gap_mm;
  if (typeof gap !== "number" || !Number.isFinite(gap) || gap2 < gap - 0.002) {
    return false;
  }
  const face = isl.wall_gap2_face_mm;
  if (!Array.isArray(face) || face.length !== 4 ||
      !face.every((v) => typeof v === "number" && Number.isFinite(v))) {
    return false;
  }
  const fdx = face[2] - face[0];
  const fdy = face[3] - face[1];
  const faceLen = Math.hypot(fdx, fdy);
  if (!(faceLen > TOL)) return false;
  if (hostBb !== null) {
    for (const [x, y] of [[face[0], face[1]], [face[2], face[3]]] as const) {
      if (x < hostBb[0] - TOL || x > hostBb[2] + TOL ||
          y < hostBb[1] - TOL || y > hostBb[3] + TOL) return false;
    }
  }
  const ib = isl.bbox_mm;
  const ptSeg = (px: number, py: number): number => {
    const t = Math.max(0, Math.min(1,
      ((px - face[0]) * fdx + (py - face[1]) * fdy) / (faceLen * faceLen)));
    return Math.hypot(px - (face[0] + t * fdx), py - (face[1] + t * fdy));
  };
  const ptBox = (px: number, py: number): number =>
    Math.hypot(
      Math.max(ib[0] - px, 0, px - ib[2]),
      Math.max(ib[1] - py, 0, py - ib[3]),
    );
  const dist = Math.min(
    ptSeg(ib[0], ib[1]), ptSeg(ib[2], ib[1]),
    ptSeg(ib[0], ib[3]), ptSeg(ib[2], ib[3]),
    ptBox(face[0], face[1]), ptBox(face[2], face[3]),
  );
  if (dist > gap2 + TOL) return false;
  const proving = isl.wall_gap_face_mm;
  if (Array.isArray(proving) && proving.length === 4 &&
      proving.every((v) => typeof v === "number" && Number.isFinite(v))) {
    const pdx = proving[2] - proving[0];
    const pdy = proving[3] - proving[1];
    const pLen = Math.hypot(pdx, pdy);
    if (pLen > TOL &&
        Math.abs(fdx * pdy - fdy * pdx) / (faceLen * pLen) <= 0.01 &&
        Math.abs((face[0] - proving[0]) * -pdy + (face[1] - proving[1]) * pdx) / pLen <= TOL) {
      return false; // collinear continuation: same channel
    }
  }
  return true;
}
interface IslandFinishClip {
  /** First clipping island's gap in record order — the
   * refusal note's gap, as before. */
  gapMm: number;
  /** Whether gapMm is a recorded wall_gap_mm or the bbox
   * bound proving the clip with no usable wall_gap_mm —
   * the refusal note names the source, never calling a
   * bbox bound a wall gap. */
  gapSource: "wall" | "bbox";
  /** Attributed clipped loop indices (partial only). */
  clippedLoops: number[];
  loopCount: number;
  partial: boolean;
  /** Sibling layer whose shared step edge rescues every
   * clipping island (v426sharedsteprecord), or the rescued
   * loop beside a partial clip. Set only when the finish
   * is admitted on the rescue — the note names it. */
  rescuedBy?: string;
}
function islandFinishClip(
  layer: PlanInputLayer,
  diaMm: number,
  siblings?: PlanInputLayer[],
  stepoverMm?: number,
): IslandFinishClip | null {
  if (layer.operation !== "pocket") return null;
  layer = guardedDescriptorLayer(layer);
  const e = layer.est;
  const islands = Array.isArray(e.islands) ? e.islands : [];
  let gapMm: number | null = null;
  let gapSource: "wall" | "bbox" = "wall";
  const validBox = (b: unknown): b is [number, number, number, number] =>
    Array.isArray(b) && b.length === 4 &&
    b.every((v) => typeof v === "number" && Number.isFinite(v)) &&
    b[2] > b[0] && b[3] > b[1];
  const lb = validBox(e.bbox_mm) ? e.bbox_mm : null;
  const sideGap = (
    ib: [number, number, number, number],
    host: [number, number, number, number],
  ) => Math.min(ib[0] - host[0], host[2] - ib[2], ib[1] - host[1], host[3] - ib[3]);
  const insideBox = (
    ib: [number, number, number, number],
    host: [number, number, number, number],
  ) => ib[0] >= host[0] - 0.002 && ib[1] >= host[1] - 0.002 &&
    ib[2] <= host[2] + 0.002 && ib[3] <= host[3] + 0.002;
  // Child-hosted island (v426loopislandchildclip): its
  // wall_gap is to the child wall and estFinish subtracts
  // only the child — it must not trigger this planner clip
  // against its loop_index loop. Same host rule as
  // estFinish (valid child bbox inside the merged bbox,
  // smaller than it; single-loop loop_index 0 provenance
  // hosts on the parent, v426islandnotchattrib).
  // Eligible hosts once (valid, inside the layer bbox,
  // smaller than it — island-independent), stabbing-indexed
  // past a small count (v426stabbingindex): existence is
  // one index query instead of a per-island scan over
  // every child. The index leaf evaluates the scan's two
  // conditions in their exact float form (containment
  // ib >= cb - 0.002 / ib <= cb + 0.002 and, for a valid
  // wg, !(wg > min side gap + 0.002)) — not containment
  // of the island box expanded by wg, which differs from
  // the wg bound at ulp boundaries; its aggregate prune
  // is conservative for both conditions.
  const eligibleHosts = lb === null ? [] : (e.child_outers ?? [])
    .map((child) => child.bbox_mm)
    .filter((cb) => validBox(cb) &&
      cb[0] >= lb[0] - 0.002 && cb[1] >= lb[1] - 0.002 &&
      cb[2] <= lb[2] + 0.002 && cb[3] <= lb[3] + 0.002 &&
      (cb[2] - cb[0]) * (cb[3] - cb[1]) < (lb[2] - lb[0]) * (lb[3] - lb[1]));
  const hostIndex = eligibleHosts.length > 32
    ? buildHostIndex(eligibleHosts.map((box) => ({ box, value: box })))
    : null;
  const childHosted = (isl: (typeof islands)[number]): boolean => {
    if (lb === null || !validBox(isl.bbox_mm)) return false;
    const ib = isl.bbox_mm;
    const wg = isl.wall_gap_mm;
    if (hostIndex !== null) {
      const g = typeof wg === "number" && Number.isFinite(wg) && wg >= 0
        ? wg : undefined;
      return hostIndex.query(ib, 0.002, g) !== null;
    }
    return (Array.isArray(e.child_outers) ? e.child_outers : []).some((child) => {
      const cb = child.bbox_mm;
      return validBox(cb) &&
        !(typeof wg === "number" && Number.isFinite(wg) && wg >= 0 &&
          wg > Math.min(ib[0] - cb[0], cb[2] - ib[2], ib[1] - cb[1], cb[3] - ib[3]) + 0.002) &&
        cb[0] >= lb[0] - 0.002 && cb[1] >= lb[1] - 0.002 &&
        cb[2] <= lb[2] + 0.002 && cb[3] <= lb[3] + 0.002 &&
        (cb[2] - cb[0]) * (cb[3] - cb[1]) < (lb[2] - lb[0]) * (lb[3] - lb[1]) &&
        ib[0] >= cb[0] - 0.002 && ib[1] >= cb[1] - 0.002 &&
        ib[2] <= cb[2] + 0.002 && ib[3] <= cb[3] + 0.002;
    });
  };
  const clipping: { isl: (typeof islands)[number]; gap: number }[] = [];
  // Bbox proof host for an absent/invalid wall_gap_mm
  // (v426partialbboxadmit): the island's attributed loop
  // bbox on a multi-loop layer, island inside it (and
  // inside the merged bbox when recorded) — the bound
  // estFinish subtracts on. Null when no host proves
  // anything: unattributed, single-loop, bogus bbox, or
  // child-hosted (its clip is the child's, not the loop's).
  const absentProofGap = (isl: (typeof islands)[number]): number | null => {
    const rings0 = e.loop_rings;
    const loops0 = e.loop_count;
    if (
      rings0 === undefined || loops0 === undefined ||
      !Number.isInteger(loops0) || loops0 < 2 ||
      rings0.length !== loops0 ||
      !Number.isInteger(isl.loop_index) ||
      isl.loop_index! < 0 || isl.loop_index! >= loops0 ||
      !validBox(isl.bbox_mm) || childHosted(isl)
    ) return null;
    const ringBb = rings0[isl.loop_index!]!.bbox_mm;
    if (!validBox(ringBb) || !insideBox(isl.bbox_mm, ringBb)) return null;
    if (lb !== null && !insideBox(isl.bbox_mm, lb)) return null;
    return sideGap(isl.bbox_mm, ringBb);
  };
  // Bogus-wide recorded gap (v426boguswiderecorded): clamp
  // to the proven host bound, not the merged bbox — the
  // shared proof estFinish subtracts by. ONE resolved-host
  // definition for the planner partial gate below:
  // attributed loop_index, else the bogus-wide proven host,
  // else the gap <= 0.01 unique-containment inference
  // (v426gapzeroasym, planner-only; estFinish's hairline
  // bound stands). Ambiguous bogus-wide candidates resolve
  // to -1 (refuse whole at the bound); a bogus present
  // loop_index never infers.
  const childCompleted = (isl: (typeof islands)[number]): boolean => {
    if (lb === null || isl.loop_index !== undefined || !validBox(isl.bbox_mm)) {
      return false;
    }
    const wg = isl.wall_gap_mm;
    if (typeof wg !== "number" || !Number.isFinite(wg) || wg < 0) return false;
    const ib = isl.bbox_mm;
    let hostBox: [number, number, number, number] | null = null;
    let hostArea = Infinity;
    let hostTies = 0;
    for (const child of e.child_outers ?? []) {
      const cb = child.bbox_mm;
      if (
        !validBox(cb) ||
        cb[0] < lb[0] - 0.002 || cb[1] < lb[1] - 0.002 ||
        cb[2] > lb[2] + 0.002 || cb[3] > lb[3] + 0.002 ||
        (cb[2] - cb[0]) * (cb[3] - cb[1]) >= (lb[2] - lb[0]) * (lb[3] - lb[1]) ||
        ib[0] < cb[0] - 0.002 || ib[1] < cb[1] - 0.002 ||
        ib[2] > cb[2] + 0.002 || ib[3] > cb[3] + 0.002
      ) continue;
      const area = (cb[2] - cb[0]) * (cb[3] - cb[1]);
      if (area < hostArea) {
        hostBox = cb;
        hostArea = area;
        hostTies = 1;
      } else if (area === hostArea) {
        hostTies += 1;
      }
    }
    if (hostBox === null || hostTies !== 1) return false;
    const childBboxGap = Math.min(
      ib[0] - hostBox[0], hostBox[2] - ib[2],
      ib[1] - hostBox[1], hostBox[3] - ib[3],
    );
    return wg <= childBboxGap + 0.002;
  };
  const bogusWide = bogusWideRecordedHosts(layer);
  const gapZeroHost = (isl: (typeof islands)[number]): number => {
    const rings0 = e.loop_rings;
    const loops0 = e.loop_count;
    const wg = isl.wall_gap_mm;
    if (
      rings0 === undefined || loops0 === undefined ||
      !Number.isInteger(loops0) || loops0 < 2 ||
      rings0.length !== loops0 ||
      typeof wg !== "number" || !Number.isFinite(wg) ||
      wg < 0 || wg > 0.01 || lb === null ||
      !validBox(isl.bbox_mm) || !insideBox(isl.bbox_mm, lb) ||
      childHosted(isl)
    ) return -1;
    let host = -1;
    for (let i = 0; i < rings0.length; i++) {
      const rb = rings0[i]!.bbox_mm;
      if (!validBox(rb) || !insideBox(rb, lb)) return -1;
      if (insideBox(isl.bbox_mm, rb)) {
        if (host !== -1) return -1; // ambiguous
        host = i;
      }
    }
    return host;
  };
  const resolvedHosts = islands.map((isl, ii) =>
    isl.loop_index !== undefined
      ? Number.isInteger(isl.loop_index) &&
        isl.loop_index >= 0 && e.loop_count !== undefined &&
        isl.loop_index < e.loop_count
        ? isl.loop_index
        : -1
      : bogusWide.has(ii)
        ? bogusWide.get(ii)!.host
        : gapZeroHost(isl) >= 0
          ? gapZeroHost(isl)
          : inferredIslandHost(layer, isl, childHosted(isl), lb) ?? -1);
  for (const [ii, isl] of islands.entries()) {
    if (childHosted(isl)) continue;
    const reach = islandWallReach(isl, lb);
    if (reach !== null && reach < 0.01) continue;
    const ib = isl.bbox_mm;
    if (!validBox(ib)) continue;
    const gap = isl.wall_gap_mm;
    if (typeof gap === "number" && Number.isFinite(gap) && gap >= 0) {
      let effective = gap;
      if (lb !== null) {
        if (!insideBox(ib, lb)) continue;
        effective = Math.min(gap, sideGap(ib, lb));
      }
      const bogus = bogusWide.get(ii);
      if (bogus !== undefined) effective = Math.min(effective, bogus.boundGapMm);
      if (diaMm > effective + 0.01 + 1e-9) {
        if (clipping.length === 0) { gapMm = effective; gapSource = "wall"; }
        clipping.push({ isl, gap: effective });
      }
      continue;
    }
    // No usable wall_gap_mm: attributed islands read the
    // bbox proof (partial admission below, hairline floor
    // included); unattributed islands read host inference
    // (exactly one ring bbox, every ring bbox present) and
    // refuse whole — the partial gate requires attribution.
    const proof = absentProofGap(isl);
    if (proof !== null) {
      if (proof > 0.01 && diaMm > proof + 0.01 + 1e-9) {
        if (clipping.length === 0) { gapMm = proof; gapSource = "bbox"; }
        clipping.push({ isl, gap: proof });
      }
      continue;
    }
    if (isl.loop_index !== undefined) continue;
    if (lb !== null && !insideBox(ib, lb)) continue;
    const hosts: [number, number, number, number][] = [];
    if (lb !== null) hosts.push(lb);
    const rings0 = e.loop_rings;
    if (
      rings0 !== undefined && Number.isInteger(isl.loop_index) &&
      isl.loop_index! >= 0 && isl.loop_index! < rings0.length
    ) {
      const ringBb = rings0[isl.loop_index!]!.bbox_mm;
      if (validBox(ringBb) && insideBox(ib, ringBb)) hosts.push(ringBb);
    }
    if (isl.loop_index === undefined) {
      const loops0 = e.loop_count;
      if (
        rings0 !== undefined && loops0 !== undefined &&
        Number.isInteger(loops0) && loops0 >= 2 && rings0.length === loops0 &&
        rings0.every((r) => validBox(r.bbox_mm) &&
          (lb === null || insideBox(r.bbox_mm as [number, number, number, number], lb)))
      ) {
        const inferred = rings0.filter((r) =>
          insideBox(ib, r.bbox_mm as [number, number, number, number]));
        if (inferred.length === 1) {
          hosts.push(inferred[0]!.bbox_mm as [number, number, number, number]);
        }
      }
    }
    const proving = hosts
      .map((host) => sideGap(ib, host))
      .filter((g) => g > 0.01 && diaMm > g + 0.01 + 1e-9);
    if (proving.length > 0) {
      const g = Math.min(...proving);
      if (clipping.length === 0) { gapMm = g; gapSource = "bbox"; }
      clipping.push({ isl, gap: g });
    }
  }
  if (clipping.length === 0) return null;
  gapMm = gapMm ?? clipping[0]!.gap;
  const refuse: IslandFinishClip = {
    gapMm, gapSource, clippedLoops: [], loopCount: loopCount(layer), partial: false,
  };
  // Shared-step rescue (loopislandstepedge §4.1,
  // v426sharedsteprecord): a clipping island whose record
  // carries shared_step_mm pairs — proven (segment, extent,
  // other_gap) on its proving face, classifier-measured
  // against the deeper region sharing that face — flies
  // when a pair proves the F13 step ring clears it: extent
  // at least dia - 0.01 - gap (the step ring stands
  // gap - toolR + extent from the island), the attaining
  // interval inside the segment shortened by toolR plus
  // the tail-clear margin (uniform tails / step transition
  // clear the attaining corner by toolR - 0.01), and
  // other_gap clear of the dia (no second channel clips).
  // No rect-fill requirement on host or sibling — the
  // record is the proof bbox fields cannot give (pentagon
  // sibling point-touching the wall carries no pair and
  // refuses; triangle base on the wall flies 34). A
  // qualifying deeper/profile sibling must be present
  // containing the segment, with the extent bounded by
  // its bbox (a hand-written extent past the sibling is
  // refused; an understated record is trusted exactly as
  // an understated wall_gap_mm). The loop's inner ring
  // must form at this pitch (collapse above toolR +
  // stepover) or the generator drops the overcut ring
  // (kerfextra). Every island must carry a recorded
  // wall_gap_mm and child outers refuse (their clip is
  // unmodelled). Anything unprovable refuses as today.
  const rescuedIslands = new Set<(typeof islands)[number]>();
  let rescuedBy: string | undefined;
  if (
    siblings !== undefined &&
    typeof stepoverMm === "number" && Number.isFinite(stepoverMm) &&
    stepoverMm > 0 && diaMm > 0 && Number.isFinite(diaMm) &&
    (e.child_outers?.length ?? 0) === 0 &&
    e.island_count === islands.length &&
    islands.every((isl) => childHosted(isl) || (
      typeof isl.wall_gap_mm === "number" &&
      Number.isFinite(isl.wall_gap_mm) && isl.wall_gap_mm >= 0 &&
      validBox(isl.bbox_mm) &&
      isl.perim_mm > 0 && Number.isFinite(isl.perim_mm)))
  ) {
    const toolR = diaMm / 2.0;
    const TOL = 0.011;
    const rescueOf = (
      isl: (typeof islands)[number], gap: number,
    ): string | null => {
      if (gap <= 0.01) return null; // hairline band: no proof
      if (Math.abs(isl.wall_gap_mm! - gap) > TOL) return null;
      const ring = Number.isInteger(isl.loop_index)
        ? e.loop_rings?.[isl.loop_index!]
        : e.loop_count === 1 ? e.loop_rings?.[0] : undefined;
      if (!ring || !(ring.collapse_mm > toolR + stepoverMm)) return null;
      const loopBb = validBox(ring.bbox_mm) ? ring.bbox_mm
        : e.loop_count === 1 ? lb : null;
      if (loopBb === null) return null;
      // Clipping second channel refutes other_gap
      // (v426admissiongap2): no rescue on this island.
      if (secondChannelClips(isl, diaMm, loopBb)) return null;
      const ib = isl.bbox_mm;
      if (ib[0] < loopBb[0] - 0.002 || ib[1] < loopBb[1] - 0.002 ||
          ib[2] > loopBb[2] + 0.002 || ib[3] > loopBb[3] + 0.002) return null;
      const face = isl.wall_gap_face_mm;
      if (!Array.isArray(face) || face.length !== 4 ||
          !face.every((v) => typeof v === "number" && Number.isFinite(v))) {
        return null;
      }
      const fdx = face[2] - face[0];
      const fdy = face[3] - face[1];
      const faceLen = Math.hypot(fdx, fdy);
      if (!(faceLen > TOL)) return null;
      for (const [x, y] of [[face[0], face[1]], [face[2], face[3]]] as const) {
        if (x < loopBb[0] - TOL || x > loopBb[2] + TOL ||
            y < loopBb[1] - TOL || y > loopBb[3] + TOL) return null;
      }
      const clipRec = isl.wall_gap_clip_mm;
      if (!Array.isArray(clipRec) || clipRec.length !== 4 ||
          !clipRec.every((v) => typeof v === "number" && Number.isFinite(v))) {
        return null;
      }
      const [t0, t1, trim0, trim1] = clipRec;
      if (t0 > t1 || t0 < -0.002 || t1 > faceLen + 0.002 ||
          trim0 < -0.001 || trim1 < -0.001) return null;
      const ux = fdx / faceLen;
      const uy = fdy / faceLen;
      const dx = gap >= toolR
        ? Math.sqrt(Math.max(0, (toolR - 0.01) ** 2 - (gap - toolR) ** 2))
        : toolR - 0.01;
      const margin = toolR + dx + TOL;
      const pairs = isl.shared_step_mm;
      if (!Array.isArray(pairs)) return null;
      for (const pair of pairs) {
        if (!Array.isArray(pair) || pair.length !== 6 ||
            !pair.every((v) => typeof v === "number" && Number.isFinite(v))) {
          continue;
        }
        const [x1, y1, x2, y2, extent, otherGap] = pair;
        if (!(extent > 0) || otherGap < diaMm - 0.01 - 1e-9) continue;
        if (Math.min(extent, toolR) < diaMm - 0.01 - gap + 0.001) continue;
        // Segment on the proving face: endpoints on its line,
        // projections inside its span.
        const proj = (x: number, y: number) =>
          (x - face[0]) * ux + (y - face[1]) * uy;
        const perp = (x: number, y: number) =>
          Math.abs((x - face[0]) * -uy + (y - face[1]) * ux);
        if (perp(x1, y1) > TOL || perp(x2, y2) > TOL) continue;
        const s0 = Math.min(proj(x1, y1), proj(x2, y2));
        const s1 = Math.max(proj(x1, y1), proj(x2, y2));
        if (s1 - s0 <= TOL || s0 < -TOL || s1 > faceLen + TOL) continue;
        if (t0 - s0 < margin || s1 - t1 < margin) continue;
        // Qualifying sibling present containing the segment,
        // extent bounded by its bbox on the outward side.
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        const islCx = (ib[0] + ib[2]) / 2;
        const islCy = (ib[1] + ib[3]) / 2;
        let nx = -uy;
        let ny = ux;
        if ((midX - islCx) * nx + (midY - islCy) * ny < 0) { nx = -nx; ny = -ny; }
        for (const other of siblings) {
          if (other.layer === layer.layer) continue;
          if ((other.part ?? null) !== (layer.part ?? null)) continue;
          const qualifying = other.operation === "profile" ||
            (other.operation === "pocket" &&
              other.floor_z != null && layer.floor_z != null &&
              other.floor_z < layer.floor_z);
          if (!qualifying) continue;
          const sb = other.est.bbox_mm;
          if (!validBox(sb)) continue;
          if (other.operation === "profile" && lb !== null &&
              sb[0] < lb[0] - TOL && sb[1] < lb[1] - TOL &&
              sb[2] > lb[2] + TOL && sb[3] > lb[3] + TOL) continue;
          const inside = (x: number, y: number) =>
            x >= sb[0] - TOL && x <= sb[2] + TOL &&
            y >= sb[1] - TOL && y <= sb[3] + TOL;
          if (!inside(x1, y1) || !inside(x2, y2)) continue;
          const bound = Math.max(
            ...[[sb[0], sb[1]], [sb[2], sb[1]], [sb[0], sb[3]], [sb[2], sb[3]]]
              .map(([cx, cy]) => (cx! - midX) * nx + (cy! - midY) * ny),
          );
          if (extent > bound + TOL) continue;
          return other.layer;
        }
      }
      return null;
    };
    for (const { isl, gap } of clipping) {
      const by = rescueOf(isl, gap);
      if (by !== null) {
        rescuedIslands.add(isl);
        rescuedBy ??= by;
      }
    }
    if (rescuedIslands.size === clipping.length) {
      return {
        gapMm, gapSource, clippedLoops: [], loopCount: e.loop_count ?? 1,
        partial: false, rescuedBy,
      };
    }
  }
  // Rect-fill rescue (v426loopislandstepedge), unioned with
  // the record proof above: a rectangular host + sibling
  // need no shared_step_mm record, and a record host needs
  // no rect fill — either proof rescues every clipping
  // island. Single-loop only (islandStepRescue refuses
  // multi-loop), so partial admission below is untouched.
  if (
    siblings !== undefined &&
    typeof stepoverMm === "number" && Number.isFinite(stepoverMm) &&
    stepoverMm > 0
  ) {
    const rectBy = islandStepRescue(layer, diaMm, siblings, stepoverMm);
    if (rectBy !== null) {
      return {
        gapMm, gapSource, clippedLoops: [], loopCount: e.loop_count ?? 1,
        partial: false, rescuedBy: rectBy,
      };
    }
  }
  // Step-edge rescue, inferred-host arm
  // (recordedgapinfer §4.5, v426stepedgerescueplan): a
  // recorded-but-unattributed island whose host loop is
  // proven by unique ring-bbox containment can still fly
  // whole when a deeper/profile sibling shares the
  // proving wall — estFinish already prices that guarded
  // form full, but the planner refused it whole (and, at
  // stack with recordedgapinfer, its partial note would
  // stand conservative). Rescue is proven, never assumed
  // from a sibling bbox alone (a pentagon sibling
  // point-touching the wall flies clipped): every island
  // recorded with no loop_index at all (attributed and
  // bogus-index forms are byte-identical — the attributed
  // rescue is sharedsteprecord's surface), no child
  // outers, complete consistent rings, each island inside
  // exactly one ring bbox with its recorded gap consistent
  // with that host (<= bbox side gap + 0.002, > 0.01), and
  // every clipping island carrying a shared_step_mm pair
  // proving the rescue at this dia: segment on a proving
  // segment validated as attaining the recorded gap (a
  // recorded wall_gap_face_mm under estFinish's validFace
  // semantics vs host/island bboxes + gap — invalid face
  // refuses, never falls back; no face: the attaining
  // host bbox side only when sideGap - gap is within 3dp
  // rounding, so a reentrant gap attaining at an unnamed
  // face is never rescued by a bbox-side pair), island
  // projection inside the segment shortened by toolR +
  // stepover
  // (generator span boundary, probe-measured), extent >=
  // dia - 0.01 - gap and other_gap >= dia - 0.01, beside a
  // qualifying sibling (same part, profile or strictly
  // deeper pocket — the estFinish guard's set) whose bbox
  // carries the segment on a side, lies outward of it, and
  // bounds the extent (also capped at the classifier's
  // 20 mm emission cap). Anything unproven refuses
  // exactly as today.
  const inferredRescuedBy = ((): string | null => {
    const rings0 = e.loop_rings;
    const loops0 = e.loop_count;
    if (
      siblings === undefined || lb === null ||
      rings0 === undefined || loops0 === undefined ||
      !Number.isInteger(loops0) || loops0 < 2 ||
      rings0.length !== loops0 ||
      e.island_count !== islands.length || islands.length === 0 ||
      (e.child_outers?.length ?? 0) > 0 ||
      islands.some((isl) => isl.loop_index !== undefined)
    ) return null;
    const toolR0 = diaMm / 2.0;
    const margin = toolR0 + (stepoverMm ?? 0);
    const tol0 = 0.0015 * loops0 + 0.001;
    const perimSum0 = rings0.reduce((sum, r) => sum + r.perim_mm, 0);
    const shrinkSum0 = rings0.reduce((sum, r) => sum + r.shrink, 0);
    if (
      !rings0.every((r) =>
        r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
        Number.isFinite(r.shrink) &&
        r.perim_mm - shrinkFactor(r.shrink) * toolR0 > 0 &&
        Number.isFinite(r.collapse_mm) && r.collapse_mm > margin &&
        validBox(r.bbox_mm) &&
        r.bbox_mm[0] >= lb[0] - 0.002 && r.bbox_mm[1] >= lb[1] - 0.002 &&
        r.bbox_mm[2] <= lb[2] + 0.002 && r.bbox_mm[3] <= lb[3] + 0.002) ||
      typeof e.perimeter_mm !== "number" || !Number.isFinite(e.perimeter_mm) ||
      Math.abs(perimSum0 - e.perimeter_mm) > tol0 ||
      (e.shrink !== undefined &&
        (!Number.isFinite(e.shrink) || Math.abs(shrinkSum0 - e.shrink) > tol0))
    ) return null;
    const qualifying = siblings.filter((other) =>
      other.layer !== layer.layer &&
      (other.part ?? null) === (layer.part ?? null) &&
      (other.operation === "profile" ||
        (other.operation === "pocket" &&
          other.floor_z != null && layer.floor_z != null &&
          other.floor_z < layer.floor_z)) &&
      validBox(other.est.bbox_mm));
    // A recorded face attaining the gap, estFinish's
    // validFace semantics: finite, non-degenerate,
    // endpoints inside the host bbox (0.01 slack), not
    // crossing the island bbox while the gap is positive,
    // and no farther than gap + 0.01 from the island bbox
    // (that distance never exceeds the true gap, so a
    // farther face — wrong side, shifted off the host —
    // cannot be attaining the recorded gap).
    const validProvingFace = (
      face: unknown,
      ib: [number, number, number, number],
      hb: [number, number, number, number],
      gap: number,
    ): face is [number, number, number, number] => {
      if (
        !Array.isArray(face) || face.length !== 4 ||
        !face.every((v) => typeof v === "number" && Number.isFinite(v))
      ) return false;
      const f = face as [number, number, number, number];
      const segLen = Math.hypot(f[2] - f[0], f[3] - f[1]);
      if (segLen <= 0.001) return false;
      for (const [x, y] of [[f[0], f[1]], [f[2], f[3]]] as const) {
        if (
          x < hb[0] - 0.01 || x > hb[2] + 0.01 ||
          y < hb[1] - 0.01 || y > hb[3] + 0.01
        ) return false;
      }
      // Segment length inside the island bbox (slab clip).
      let t0 = 0;
      let t1 = 1;
      for (const [p, d, lo, hi] of [
        [f[0], f[2] - f[0], ib[0], ib[2]],
        [f[1], f[3] - f[1], ib[1], ib[3]],
      ] as const) {
        if (d === 0) {
          if (p < lo || p > hi) { t1 = t0; break; }
        } else {
          const ta = (lo - p) / d;
          const tb = (hi - p) / d;
          t0 = Math.max(t0, Math.min(ta, tb));
          t1 = Math.min(t1, Math.max(ta, tb));
        }
      }
      if (gap > 0.01 && Math.max(0, t1 - t0) * segLen > 0.01) return false;
      const ptSeg = (px: number, py: number): number => {
        const dx = f[2] - f[0];
        const dy = f[3] - f[1];
        const t = Math.max(0, Math.min(1,
          ((px - f[0]) * dx + (py - f[1]) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(px - (f[0] + t * dx), py - (f[1] + t * dy));
      };
      const ptBox = (px: number, py: number): number =>
        Math.hypot(
          Math.max(ib[0] - px, 0, px - ib[2]),
          Math.max(ib[1] - py, 0, py - ib[3]),
        );
      const dist = Math.min(
        ptSeg(ib[0], ib[1]), ptSeg(ib[2], ib[1]),
        ptSeg(ib[0], ib[3]), ptSeg(ib[2], ib[3]),
        ptBox(f[0], f[1]), ptBox(f[2], f[3]),
      );
      return dist <= gap + 0.01;
    };
    let rescuer: string | null = null;
    for (const isl of islands) {
      const recordedGap = isl.wall_gap_mm;
      if (
        !(isl.perim_mm > 0) || !Number.isFinite(isl.perim_mm) ||
        !validBox(isl.bbox_mm)
      ) return null;
      const ib = isl.bbox_mm;
      const hosts = rings0.filter((r) => {
        const hb = r.bbox_mm!;
        return ib[0] >= hb[0] - 0.002 && ib[1] >= hb[1] - 0.002 &&
          ib[2] <= hb[2] + 0.002 && ib[3] <= hb[3] + 0.002;
      });
      if (hosts.length !== 1) return null;
      const hb = hosts[0]!.bbox_mm!;
      const sideGaps = [ib[0] - hb[0], hb[2] - ib[2], ib[1] - hb[1], hb[3] - ib[3]];
      const sideGap = Math.min(...sideGaps);
      // Absent/invalid recorded gap: the inferred host side
      // gap is the proven channel (post-B absent inference).
      const gap =
        typeof recordedGap === "number" && Number.isFinite(recordedGap) &&
        recordedGap > 0.01
          ? recordedGap
          : sideGap;
      if (gap <= 0.01 || gap > sideGap + 0.002) return null;
      if (diaMm <= gap + 0.01 + 1e-9) continue; // does not clip
      // Proving segment, validated as attaining the
      // recorded gap before any pair proof: a recorded
      // face must pass validProvingFace (an invalid face
      // refuses the rescue rather than falling back to a
      // bbox side the record never named); with no face,
      // the attaining host bbox side proves the channel
      // only when sideGap - gap is within 3dp rounding
      // (classifier gap floored 3dp, bboxes rounded 3dp),
      // so a reentrant gap far under the side gap — which
      // attains at an unnamed face inside the bbox gap —
      // is never rescued by a bbox-side pair.
      const face = isl.wall_gap_face_mm;
      const sideSeg: [number, number, number, number][] = [
        [hb[0], hb[1], hb[0], hb[3]], [hb[2], hb[1], hb[2], hb[3]],
        [hb[0], hb[1], hb[2], hb[1]], [hb[0], hb[3], hb[2], hb[3]],
      ];
      let proving: [number, number, number, number];
      if (face !== undefined) {
        if (!validProvingFace(face, ib, hb, gap)) return null;
        proving = face;
      } else {
        if (sideGap - gap > 0.002 + 1e-9) return null;
        proving = sideSeg[sideGaps.indexOf(sideGap)]!;
      }
      const pairs = isl.shared_step_mm;
      if (!Array.isArray(pairs)) return null;
      let proven: string | null = null;
      for (const pair of pairs) {
        if (
          !Array.isArray(pair) || pair.length !== 6 ||
          !pair.every((v) => typeof v === "number" && Number.isFinite(v))
        ) continue;
        const [x1, y1, x2, y2, extent, otherGap] = pair;
        if (
          extent < diaMm - 0.01 - gap - 1e-9 || extent > 20.002 ||
          otherGap < diaMm - 0.01 - 1e-9
        ) continue;
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLen = Math.hypot(dx, dy);
        if (!(segLen > 0)) continue;
        const ux = dx / segLen;
        const uy = dy / segLen;
        // Segment collinear with and inside the proving
        // segment (0.02 mm boundary tolerance).
        const pdx = proving[2] - proving[0];
        const pdy = proving[3] - proving[1];
        const plen = Math.hypot(pdx, pdy);
        if (!(plen > 0)) continue;
        const cross = Math.abs(ux * (pdy / plen) - uy * (pdx / plen));
        const distToLine = Math.abs(
          (x1 - proving[0]) * (pdy / plen) - (y1 - proving[1]) * (pdx / plen),
        );
        const proj = (x: number, y: number) =>
          (x - proving[0]) * (pdx / plen) + (y - proving[1]) * (pdy / plen);
        if (
          cross > 1e-6 || distToLine > 0.02 ||
          proj(x1, y1) < -0.02 || proj(x1, y1) > plen + 0.02 ||
          proj(x2, y2) < -0.02 || proj(x2, y2) > plen + 0.02
        ) continue;
        // Island projection inside the shortened segment.
        const along = (x: number, y: number) => (x - x1) * ux + (y - y1) * uy;
        const corners = [
          along(ib[0], ib[1]), along(ib[0], ib[3]),
          along(ib[2], ib[1]), along(ib[2], ib[3]),
        ];
        if (
          Math.min(...corners) < margin - 0.002 ||
          Math.max(...corners) > segLen - margin + 0.002
        ) continue;
        // Qualifying sibling carrying the segment on a bbox
        // side, outward of the island, bounding the extent.
        for (const other of qualifying) {
          const sb = other.est.bbox_mm!;
          const onSide =
            (Math.abs(x1 - sb[0]) <= 0.02 && Math.abs(x2 - sb[0]) <= 0.02) ||
            (Math.abs(x1 - sb[2]) <= 0.02 && Math.abs(x2 - sb[2]) <= 0.02) ||
            (Math.abs(y1 - sb[1]) <= 0.02 && Math.abs(y2 - sb[1]) <= 0.02) ||
            (Math.abs(y1 - sb[3]) <= 0.02 && Math.abs(y2 - sb[3]) <= 0.02);
          const inside =
            x1 >= sb[0] - 0.02 && x1 <= sb[2] + 0.02 &&
            x2 >= sb[0] - 0.02 && x2 <= sb[2] + 0.02 &&
            y1 >= sb[1] - 0.02 && y1 <= sb[3] + 0.02 &&
            y2 >= sb[1] - 0.02 && y2 <= sb[3] + 0.02;
          if (!onSide || !inside) continue;
          const bound = Math.abs(ux) > Math.abs(uy)
            ? sb[3] - sb[1]
            : sb[2] - sb[0];
          if (extent > bound + 0.002) continue;
          const sideOf = (x: number, y: number) =>
            (x - x1) * uy - (y - y1) * ux;
          const islSide = sideOf((ib[0] + ib[2]) / 2, (ib[1] + ib[3]) / 2);
          const sibSide = sideOf((sb[0] + sb[2]) / 2, (sb[1] + sb[3]) / 2);
          if (!(islSide * sibSide < 0)) continue;
          proven = other.layer;
          break;
        }
        if (proven !== null) break;
      }
      if (proven === null) return null;
      rescuer = proven;
    }
    return rescuer;
  })();
  if (inferredRescuedBy !== null) {
    return {
      gapMm, gapSource, clippedLoops: [], loopCount: e.loop_count ?? 1,
      partial: false, rescuedBy: inferredRescuedBy,
    };
  }
  const rings = e.loop_rings;
  const loops = e.loop_count;
  if (
    rings === undefined || loops === undefined ||
    !Number.isInteger(loops) || loops < 2 || rings.length !== loops ||
    e.island_count !== islands.length ||
    !islands.every((isl, ii) =>
      (childCompleted(isl) || resolvedHosts[ii]! >= 0) &&
      isl.perim_mm > 0 && Number.isFinite(isl.perim_mm) &&
      validBox(isl.bbox_mm) &&
      ((typeof isl.wall_gap_mm === "number" &&
        Number.isFinite(isl.wall_gap_mm) && isl.wall_gap_mm >= 0) ||
        absentProofGap(isl) !== null))
  ) return refuse;
  const toolR = diaMm / 2.0;
  const tol = 0.0015 * loops + 0.001; // 3 dp rounding per record + merged
  const perimSum = rings.reduce((s, r) => s + r.perim_mm, 0);
  const shrinkSum = rings.reduce((s, r) => s + r.shrink, 0);
  const consistent =
    rings.every((r) =>
      r.perim_mm > 0 && Number.isFinite(r.perim_mm) &&
      Number.isFinite(r.shrink) &&
      trimContourLen(r.perim_mm, r.shrink, toolR, r.trim_events) > 0 &&
      Number.isFinite(r.collapse_mm) && r.collapse_mm >= 0 &&
      (r.bbox_mm === undefined || validBox(r.bbox_mm))) &&
    typeof e.perimeter_mm === "number" && Number.isFinite(e.perimeter_mm) &&
    Math.abs(perimSum - e.perimeter_mm) <= tol &&
    (e.shrink === undefined ||
      (Number.isFinite(e.shrink) && Math.abs(shrinkSum - e.shrink) <= tol)) &&
    islands.every((isl, ii) => {
      if (childCompleted(isl)) return true;
      const lb = rings[resolvedHosts[ii]!]!.bbox_mm;
      if (lb === undefined) return true;
      const ib = isl.bbox_mm;
      return ib[0] >= lb[0] - 0.002 && ib[1] >= lb[1] - 0.002 &&
        ib[2] <= lb[2] + 0.002 && ib[3] <= lb[3] + 0.002;
    });
  if (!consistent) return refuse;
  const clipped = new Set<number>();
  islands.forEach((isl, ii) => {
    if (childHosted(isl) || rescuedIslands.has(isl)) return;
    const lb = rings[resolvedHosts[ii]!]!.bbox_mm;
    const reach = islandWallReach(isl, lb ?? null);
    if (reach !== null && reach < 0.01) return;
    const wg = isl.wall_gap_mm;
    if (typeof wg === "number" && Number.isFinite(wg) && wg >= 0) {
      const bboxClips = lb !== undefined &&
        sideGap(isl.bbox_mm, lb) < diaMm - 0.01 - 1e-9;
      const bogus = bogusWide.get(ii);
      const effective = bogus !== undefined
        ? Math.min(wg, bogus.boundGapMm)
        : wg;
      if (diaMm > effective + 0.01 + 1e-9 || bboxClips) {
        clipped.add(resolvedHosts[ii]!);
      }
      return;
    }
    const proof = absentProofGap(isl);
    if (proof !== null && proof > 0.01 && diaMm > proof + 0.01 + 1e-9) {
      clipped.add(resolvedHosts[ii]!);
    }
  });
  const cleanForms = rings.some((r, i) =>
    !clipped.has(i) && plausibleCollapse(r.collapse_mm) && (r.collapse_mm > toolR || bandFormsAt(r.collapse_bands_mm, toolR)));
  if (clipped.size === 0 || clipped.size >= loops || !cleanForms) {
    return refuse;
  }
  return {
    gapMm,
    gapSource,
    clippedLoops: [...clipped].sort((a, b) => a - b),
    loopCount: loops,
    partial: true,
    ...(rescuedBy !== undefined ? { rescuedBy } : {}),
  };
}

/** The partial-clip finish note suffix: which loop(s) the
 * finish ring does not fly, and what stays uncut there. */
function partialClipNote(clip: IslandFinishClip, uncut: string): string {
  const loops = clip.clippedLoops.map((i) => i + 1).join(", ");
  const label = clip.gapSource === "bbox"
    ? `island bbox gap ${pyFormatFixed(clip.gapMm, 2)} mm (no usable wall_gap_mm)`
    : `island wall gap ${pyFormatFixed(clip.gapMm, 2)} mm`;
  return `; ${label} clips loop ${loops} of ${clip.loopCount} — ${uncut} uncut there`;
}

/** Per-loop rough allowance for a partial clip
 * (v426loopislandroughallow producer): clipped loops rough
 * to design (0 — no finish flies there to remove stock),
 * clean loops keep the allowance. Rough price uses the
 * per-loop mean allowance (area term likewise). */
function partialAllowanceByLoop(clip: IslandFinishClip | null, allow: number): number[] | undefined {
  if (!clip?.partial) return undefined;
  const clipped = new Set(clip.clippedLoops);
  return Array.from({ length: clip.loopCount }, (_, i) => clipped.has(i) ? 0 : allow);
}
function meanAllowance(byLoop: number[] | undefined, allow: number): number {
  return byLoop ? byLoop.reduce((a, b) => a + b, 0) / byLoop.length : allow;
}

/** Provable step-edge rescue (loopislandplanner §4.3,
 * v426loopislandstepedge): the sibling layer whose F13 step
 * ring rescues every island-clipped finish loop on this
 * layer at this diameter, or null when the rescue is not
 * provable from the records. A deeper/profile sibling
 * sharing the proving wall rides the finish ring on that
 * wall (ring offset toolR - extent instead of toolR), so a
 * gap the uniform ring clips can fly whole — rect gap 5 +
 * deeper rect sharing the wall flies 34 moves and estFinish
 * prices it, but the planner refused it (census in
 * planner_loop_island_stepedge.test.ts). Bbox records alone
 * cannot prove it: a pentagon sibling with the same bbox
 * point-touching the wall, a 1 mm-deep sibling (extent
 * under dia - 0.01 - gap), and a partial-span sibling whose
 * shortened shared interval leaves uniform tails over the
 * island all clip while estFinish prices the guard. The
 * provable form is rectangular on both sides: host and
 * sibling single-loop with area filling the bbox and the
 * bbox perimeter (a simple loop inside its bbox with the
 * bbox's area is the rectangle; the perimeter pin bounds
 * any notch the area tolerance could hide), the proving
 * face on a host bbox side with the island's bbox gap on
 * that side attaining wall_gap_mm and its other bbox gaps
 * clear of the dia (no other wall clips), a qualifying
 * sibling (same part, profile or strictly deeper pocket,
 * no islands of its own) filling its bbox against that
 * side with extent at least dia - 0.01 - gap (the step
 * ring then stands gap - toolR + extent from the island,
 * at least toolR - 0.01), and the island projection inside
 * the shared interval shortened by toolR at each end (the
 * generator's gouge shortening) plus the tail-clear margin
 * — the uniform tails and the perpendicular step then clear
 * the island corner by toolR - 0.01. The host's narrow
 * dimension must also form an inner ring at this pitch, or
 * the generator drops the overcut ring for the uniform one
 * (v426kerfextra). Every island must carry a recorded
 * wall_gap_mm; multi-loop / child-outer hosts refuse (the
 * per-loop partial admission is v426loopislandplanner's).
 * Anything unprovable refuses exactly as today. */
function islandStepRescue(
  layer: PlanInputLayer,
  diaMm: number,
  siblings: PlanInputLayer[],
  stepoverMm: number,
): string | null {
  const e = layer.est;
  type Bbox = [number, number, number, number];
  const validBox = (b: unknown): b is Bbox =>
    Array.isArray(b) && b.length === 4 &&
    b.every((v) => typeof v === "number" && Number.isFinite(v)) &&
    b[2] > b[0] && b[3] > b[1];
  const TOL = 0.011; // 3 dp record rounding + slack
  // The bbox this layer's single loop provably fills as a
  // rectangle, or null.
  const rectFill = (l: PlanInputLayer): Bbox | null => {
    const le = l.est;
    if (le.loop_count !== 1 || (le.child_outers?.length ?? 0) > 0) return null;
    const bb = le.bbox_mm;
    if (!validBox(bb)) return null;
    const w = bb[2] - bb[0];
    const h = bb[3] - bb[1];
    if (
      typeof le.area_mm2 !== "number" || !Number.isFinite(le.area_mm2) ||
      Math.abs(le.area_mm2 - w * h) > 0.002 * (w + h) + 0.002
    ) return null;
    if (
      typeof le.perimeter_mm !== "number" || !Number.isFinite(le.perimeter_mm) ||
      Math.abs(le.perimeter_mm - 2 * (w + h)) > TOL
    ) return null;
    if (
      le.shrink !== undefined &&
      (!Number.isFinite(le.shrink) || Math.abs(le.shrink - 8) > TOL)
    ) return null;
    return bb;
  };
  const toolR = diaMm / 2.0;
  if (!(diaMm > 0) || !Number.isFinite(diaMm)) return null;
  if (!(stepoverMm > 0) || !Number.isFinite(stepoverMm)) return null;
  const hostBb = rectFill(layer);
  if (hostBb === null) return null;
  // Inner ring forms at this pitch, or kerfextra drops the
  // overcut ring for the clipping uniform one.
  if (Math.min(hostBb[2] - hostBb[0], hostBb[3] - hostBb[1]) <=
      2 * (toolR + stepoverMm) + TOL) return null;
  const islands = e.islands ?? [];
  if (islands.length === 0 || e.island_count !== islands.length) return null;
  let rescuedBy: string | null = null;
  for (const isl of islands) {
    const gap = isl.wall_gap_mm;
    if (typeof gap !== "number" || !Number.isFinite(gap) || gap < 0) return null;
    if (!validBox(isl.bbox_mm) || !(isl.perim_mm > 0) || !Number.isFinite(isl.perim_mm)) {
      return null;
    }
    // Clipping second channel refutes the other-bbox-gap
    // clearance (v426admissiongap2): no rect rescue.
    if (secondChannelClips(isl, diaMm, hostBb)) return null;
    if (diaMm <= gap + 0.01 + 1e-9) continue; // does not clip
    const ib = isl.bbox_mm;
    if (
      ib[0] < hostBb[0] - 0.002 || ib[1] < hostBb[1] - 0.002 ||
      ib[2] > hostBb[2] + 0.002 || ib[3] > hostBb[3] + 0.002
    ) return null;
    // Proving side from the recorded face: an axis-aligned
    // segment on a host bbox side. Side order left/right/
    // bottom/top, matching the bbox-gap order below.
    const face = isl.wall_gap_face_mm;
    if (
      !Array.isArray(face) || face.length !== 4 ||
      !face.every((v) => typeof v === "number" && Number.isFinite(v))
    ) return null;
    const gaps = [ib[0] - hostBb[0], hostBb[2] - ib[2], ib[1] - hostBb[1], hostBb[3] - ib[3]];
    let side = -1;
    if (Math.abs(face[0] - face[2]) <= TOL) {
      if (Math.abs(face[0] - hostBb[0]) <= TOL) side = 0;
      else if (Math.abs(face[0] - hostBb[2]) <= TOL) side = 1;
    } else if (Math.abs(face[1] - face[3]) <= TOL) {
      if (Math.abs(face[1] - hostBb[1]) <= TOL) side = 2;
      else if (Math.abs(face[1] - hostBb[3]) <= TOL) side = 3;
    }
    if (side < 0) return null;
    const vertical = side < 2;
    const faceSpan: [number, number] = vertical
      ? [Math.min(face[1], face[3]), Math.max(face[1], face[3])]
      : [Math.min(face[0], face[2]), Math.max(face[0], face[2])];
    const hostSpan: [number, number] = vertical
      ? [hostBb[1], hostBb[3]]
      : [hostBb[0], hostBb[2]];
    if (
      faceSpan[1] - faceSpan[0] <= TOL ||
      faceSpan[0] < hostSpan[0] - TOL || faceSpan[1] > hostSpan[1] + TOL
    ) return null;
    // The face side attains the recorded gap; every other
    // wall clears the dia, so no other ring segment clips.
    if (Math.abs(gaps[side]! - gap) > TOL) return null;
    if (gaps.some((g, i) => i !== side && g < diaMm - 0.01 - 1e-9)) return null;
    const proj: [number, number] = vertical ? [ib[1], ib[3]] : [ib[0], ib[2]];
    // Tail-clear margin past the shortened shared interval:
    // the step segment and uniform tail clear the island
    // corner by toolR - 0.01 only this far along the wall.
    const dx = gap >= toolR
      ? Math.sqrt(Math.max(0, (toolR - 0.01) ** 2 - (gap - toolR) ** 2))
      : toolR - 0.01;
    const margin = toolR + dx + TOL;
    let found: string | null = null;
    for (const other of siblings) {
      if (other.layer === layer.layer) continue;
      if ((other.part ?? null) !== (layer.part ?? null)) continue;
      const qualifying = other.operation === "profile" ||
        (other.operation === "pocket" &&
          other.floor_z != null && layer.floor_z != null &&
          other.floor_z < layer.floor_z);
      if (!qualifying) continue;
      if ((other.est.island_count ?? 0) > 0 || (other.est.islands?.length ?? 0) > 0) {
        continue;
      }
      const sb = rectFill(other);
      if (sb === null) continue;
      // Adjacent outside the proving side: near edge on the
      // side line, body beyond it; span along the side and
      // depth away from it.
      let depth: number;
      let span: [number, number];
      if (side === 0) {
        if (Math.abs(sb[2] - hostBb[0]) > TOL) continue;
        depth = sb[2] - sb[0]; span = [sb[1], sb[3]];
      } else if (side === 1) {
        if (Math.abs(sb[0] - hostBb[2]) > TOL) continue;
        depth = sb[2] - sb[0]; span = [sb[1], sb[3]];
      } else if (side === 2) {
        if (Math.abs(sb[3] - hostBb[1]) > TOL) continue;
        depth = sb[3] - sb[1]; span = [sb[0], sb[2]];
      } else {
        if (Math.abs(sb[1] - hostBb[3]) > TOL) continue;
        depth = sb[3] - sb[1]; span = [sb[0], sb[2]];
      }
      // Step extent into the sibling, capped at toolR by the
      // generator's march; the step ring stands
      // gap - toolR + extent from the island.
      if (Math.min(depth, toolR) < diaMm - 0.01 - gap + TOL) continue;
      const shared: [number, number] = [
        Math.max(span[0], hostSpan[0]),
        Math.min(span[1], hostSpan[1]),
      ];
      if (proj[0] - shared[0] < margin || shared[1] - proj[1] < margin) continue;
      found = other.layer;
      break;
    }
    if (found === null) return null;
    rescuedBy ??= found;
  }
  return rescuedBy;
}

/** The shared-step rescue finish note suffix: the step edge
 * flies the clipped channel, named, never silent. The gap
 * label names its source (wall vs bbox bound). */
function rescuedNote(clip: IslandFinishClip): string {
  return clip.rescuedBy !== undefined
    ? `; ${clip.gapSource === "bbox" ? `island bbox gap ${pyFormatFixed(clip.gapMm, 2)} mm (no usable wall_gap_mm)` : `island wall gap ${pyFormatFixed(clip.gapMm, 2)} mm`} rescued by the step edge into ${clip.rescuedBy}`
    : "";
}

/** Two-pass variant of an assigned entry list (BRA-14):
 * every pocket whose corners the roughing tool would round
 * beyond their design radius gets a rough pass (with a wall
 * allowance) plus a finish pass with the smallest smaller
 * endmill in the set. Returns the new entry list, or null
 * if no pocket benefits or no finish tool exists in the set. */
function finishVariant(
  entries: AssignedEntry[],
  emSet: Set<number>,
  emTools: Map<number, PlanTool>,
  st: ToolplanSettings,
  siblings: PlanInputLayer[],
): AssignedEntry[] | null {
  const allow = st.finish_allowance_mm ?? 0.5;
  const out: AssignedEntry[] = [];
  let anyFinish = false;
  for (const e of entries) {
    if (e.operation !== "pocket") {
      out.push(e);
      continue;
    }
    // V4.17: only single-pass pockets split — a pocket that
    // already carries a rough+finish pair (bull-nose floor
    // fillet, from the base assignment) keeps its finish;
    // re-splitting would double the passes.
    if (e.kind !== "endmill") {
      out.push(e);
      continue;
    }
    // B24: a pocket cut with a deliberate overcut has a
    // centreline pass — a rough pass with a wall allowance
    // would leave the walls overcut anyway, so the finish
    // variant never applies to overcut pockets (single pass).
    if (e.overcut_mm_per_side > 0) {
      out.push(e);
      continue;
    }
    const L = e._L;
    const corner = L.est.corner_radius_mm ?? null;
    const roughR = e.tool.dia_mm / 2.0;
    if (corner === null || corner === undefined || corner >= roughR) {
      out.push(e); // round pocket, or the rough tool already fits the corner
      continue;
    }
    const smaller = [...emSet].sort((a, b) => a - b).filter((d) => d < e.tool.dia_mm);
    if (smaller.length === 0) {
      // Decision (v426smallestroughnote, finishvariantnote
      // §4.1): at the smallest standard rough tool a
      // clipping island gap stays SILENT in the single-pass
      // note — no "clips any finish" form. The refusal note
      // names a refused next-standard finish dia; here none
      // exists, "clips any" is false for gap > 0.01 (clip
      // rule dia > gap + 0.01; a smaller custom tool would
      // fly), smallest is config-relative (adding a smaller
      // standard tool moves this boundary and the ordinary
      // refusal/finish machinery takes over), and corners
      // are already at the minimum standard radius. Pinned
      // in smallest_rough_note.test.ts.
      return null; // set has no smaller tool to finish with
    }
    const ftool = emTools.get(smaller[0]!)!;
    // The rough pass leaves `allow` mm on the walls, so its
    // rings sit roughR + allow from the wall: they fit only if
    // the pocket's narrowest width exceeds twice that offset.
    // A slot the rough tool only just fits takes no rough pass
    // at all — the generator would emit empty level entries
    // that fail job-model validation — so the pocket stays a
    // single pass and the finish variant skips it.
    const minWidth = plausibleMinWidth(L.est.min_width_mm) ? L.est.min_width_mm : null;
    if (minWidth !== null && minWidth !== undefined && minWidth <= 2 * (roughR + allow)) {
      out.push(e);
      continue;
    }
    // v426notchgap: the finish tool is the smallest smaller
    // endmill in the set, so if the true island-wall gap clips
    // it on every loop no finish tool in the set flies — the
    // pocket stays a single pass rather than pricing a finish
    // the generator skips whole (finish_clipped_by_island).
    // A partial clip (v426loopislandplanner) admits: the
    // clean loops' finish flies and prices per loop, the
    // clipped loop keeps the rough allowance (note + corner
    // gate below). Where the clip would refuse whole, a
    // provable sibling step-edge rescue admits it instead
    // (v426loopislandstepedge rect-fill proof unioned with
    // v426sharedsteprecord's record proof inside
    // islandFinishClip — either proof rescues; partial
    // admission is never overridden).
    const clip = islandFinishClip(L, ftool.dia_mm, siblings, ftool.stepover_mm);
    if (clip !== null && !clip.partial && clip.rescuedBy === undefined) {
      out.push(e);
      continue;
    }
    // Rough: same tool, but it leaves `allow` mm on the walls.
    const area = L.est.area_mm2 ?? 0;
    const perim = L.est.perimeter_mm ?? 0;
    const byLoop = partialAllowanceByLoop(clip, allow);
    const roughAllow = meanAllowance(byLoop, allow);
    const rough: AssignedEntry = {
      ...e,
      kind: "rough",
      allowance_mm: allow,
      ...(byLoop ? { allowance_by_loop_mm: byLoop } : {}),
      note: `rough, ${pyFormatG(allow, 6)} mm wall allowance (corners left R${pyFormatFixed(roughR, 2)} mm)`,
      seconds: estPocket(L, e.tool, st, Math.max(0.0, area - perim * roughAllow), roughAllow, e.overcut_mm_per_side ?? 0, siblings),
    };
    out.push(rough);
    const finish: AssignedEntry = {
      ...e,
      tool: ftool,
      tool_id: ftool.id,
      kind: "finish",
      allowance_mm: 0.0,
      note: `finish pass — corners to R${pyFormatFixed(ftool.dia_mm / 2, 2)} mm` +
        (clip?.partial
          ? partialClipNote(clip, "the rough allowance")
          : "") +
        (clip !== null ? rescuedNote(clip) : ""),
      seconds: estFinish(L, ftool, st, siblings),
      ...(clip?.partial
        ? { finish_partial_corner_mm: roughR + allow }
        : {}),
      depends_on_entry: out.length - 1, // after its rough pass
      depends_on: undefined,
    };
    out.push(finish);
    anyFinish = true;
  }
  return anyFinish ? out : null;
}

/** Every pocket whose corners the FINAL tool would round
 * beyond max_corner_radius_mm fails the gate. The design
 * corner radius is not gated (a round pocket's radius is
 * the design, not a tool artefact) — only the tool-imposed
 * radius counts. */
function cornerGateOk(entries: AssignedEntry[], maxCorner: number): boolean {
  const byLayer = new Map<string, AssignedEntry[]>();
  for (const e of entries) {
    if (e.operation !== "pocket") continue;
    const g = byLayer.get(e.layer) ?? [];
    g.push(e);
    byLayer.set(e.layer, g);
  }
  for (const es of byLayer.values()) {
    const corner = es[0]!._L.est.corner_radius_mm ?? null;
    if (corner === null || corner === undefined) continue;
    // A partial island-clip finish (v426loopislandplanner)
    // leaves the clipped loop at the rough corner +
    // allowance — the gate reads that radius, not the
    // finish tool's.
    const finalR = Math.max(
      Math.min(...es.map((e) => e.tool.dia_mm / 2.0)),
      ...es.map((e) => e.finish_partial_corner_mm ?? 0),
    );
    if (finalR > corner && finalR > maxCorner) return false;
  }
  return true;
}

function isOuterProfile(layer: PlanInputLayer): boolean {
  return layer.layer === "PROFILE_THRU" || layer.layer.endsWith("__PROFILE_THRU");
}

/** Tabs for EVERY profile layer, not just the outer one.
 * A profile cut is a closed loop, and whatever is inside
 * the loop is a separate piece when the cut finishes: the
 * part itself on the outer profile, a slug on a through cut
 * (a doughnut hole is the clear case — its centre is a solid
 * disc, not sawdust, and it goes flying without tabs).
 * Drilled/bored holes need no tabs — the material leaves as
 * chips. Through-cut slots are closed loops too, so they get
 * tabs as well. Count scales with perimeter: a small slug
 * does not need (or fit) 4 tabs; config count is the maximum. */
export function tabsForLayer(layer: PlanInputLayer, st: ToolplanSettings): PlanLayerTabs | null {
  const t = st.tabs;
  if (!t.enabled) return null;
  if (layer.operation !== "profile") return null;
  const perim = layer.est.perimeter_mm ?? 0;
  let length = t.length_mm ?? 5.0;
  if (perim > 0) {
    // A tab must be a small fraction of the profile, not longer
    // than the part itself. Floor at 2 mm so it still holds.
    length = Math.min(length, Math.max(2.0, perim / 10.0));
  }
  let count = t.count ?? 4;
  if (perim > 0) {
    count = Math.min(count, perim < 80 ? 2 : perim < 150 ? 3 : 4);
  }
  // A tab count is a whole number of tabs
  // (v426fractionaltabcount): the config routes reject a
  // fractional count (integer >= 1), but direct settings /
  // a hand-edited snapshot bypass that validation, and a
  // fractional count centred the generator's last span on
  // the loop end — clamped half-width, filtered empty at
  // length <= 0.02, diagonal flown while the estimator
  // priced fractional transitions. Round the tier-capped
  // count to the nearest integer (0.5 -> 1 keeps its tab);
  // hostile negative/non-finite counts place no tab (the
  // placed-0 diagonal bound prices it). Integer counts
  // are unchanged. The generator applies the same rule to
  // a stored plan's count (buildProfile).
  count = Number.isFinite(count) ? Math.max(0, Math.round(count)) : 0;
  // Peak (B23): tab height 3 mm by default —
  // the 1.0 mm flat tabs lost the part on the first cut. The peak
  // is capped below the part thickness: a tab at or above the part
  // thickness leaves no separation (the profile never cuts through
  // at the tab). Cap rule: peak = min(configured, 0.5 * part
  // thickness) — at least half the part's height is cut through at
  // every tab, so the part still separates by hand. The part
  // thickness is the plan's part-z-top map (set by planTools);
  // when it is not known the configured peak stands.
  let thick = t.thickness_mm ?? 3.0;
  const zt = st._part_z_top ?? {};
  const partThick = layer.part !== undefined ? zt[layer.part] : undefined;
  if (partThick !== undefined) thick = Math.min(thick, 0.5 * partThick);
  return { count, length_mm: pyRound(length, 2), thickness_mm: pyRound(thick, 3) };
}

/** Largest endmill this layer's part allows (Brandon Nov 21):
 * max_endmill_ratio of the part's smallest footprint
 * dimension. part_min_dim is a float (one part) or
 * {part_prefix: min_dim}; layers in a merged job carry
 * "part". Null when the part size is unknown — then there
 * is no cap. The cap never goes below
 * max_endmill_floor_mm (1/4 in). */
function toolCapMm(
  layer: PlanInputLayer,
  partMinDim: Record<string, number> | number | null | undefined,
  st: ToolplanSettings,
): number | null {
  const ratio = st.max_endmill_ratio;
  if (ratio === null || ratio === undefined) return null;
  let dim: number | null | undefined;
  if (partMinDim !== null && partMinDim !== undefined && typeof partMinDim === "object") {
    dim = layer.part !== undefined ? partMinDim[layer.part] : undefined;
  } else {
    dim = partMinDim ?? null;
  }
  if (dim === null || dim === undefined) return null;
  const floor = st.max_endmill_floor_mm;
  let cap = dim * ratio;
  if (floor !== null && floor !== undefined) cap = Math.max(cap, floor);
  return cap;
}

/** An endmill needs clearance to move inside a pocket/slot.
 * BRA-22: the clearance is proportional to the tool — half
 * its diameter — capped at the old flat 0.5 mm. */
export function fits(toolDia: number, minWidthMm: number): boolean {
  const mw = plausibleMinWidth(minWidthMm) ? minWidthMm : 0;
  return toolDia <= mw - Math.min(0.5, 0.5 * toolDia);
}

/** How far a too-wide tool would cut into each wall of a
 * pocket/slot of width minWidthMm (B24): (dia - width)/2
 * when the tool is wider than the channel, else 0.0. A tool
 * narrower than the channel never overcuts — whether it has
 * room to move is fits' business, not this (a narrow tool
 * failing clearance stays a hard failure; only a too-wide
 * tool is rescued, by running down the channel centreline). */
export function overcutMmPerSide(toolDia: number, minWidthMm: number): number {
  const mw = plausibleMinWidth(minWidthMm) ? minWidthMm : 0;
  return Math.max(0.0, (toolDia - mw) / 2.0);
}

/** The overcut a pocket/slot of this width may take (B24):
 * the smaller of max_overcut_mm_per_side (default 1.0
 * mm/side) and a quarter of the channel width. The absolute
 * cap alone would let a big tool erase a narrow feature — a
 * 3.17 mm tool in a 1.5 mm slot overcuts 0.84 mm/side, 56%
 * of the width — so the relative cap is the safety rail:
 * the overcut never exceeds a quarter of the feature's
 * width. */
export function overcutLimitMmPerSide(minWidthMm: number, st: ToolplanSettings): number {
  const mw = plausibleMinWidth(minWidthMm) ? minWidthMm : 0;
  return Math.min(st.max_overcut_mm_per_side, 0.25 * mw);
}

/** Largest endmill this layer's part may use for a PROFILE
 * (B24 kookabus fix): the layout was packed for the
 * pre-plan's per-part profile tools, so a merged plan's
 * profile tools must not exceed them, or the packed gaps
 * don't fit and the BRA-16 spacing re-check fails the run.
 * profileCaps is {part_prefix: max_dia_mm} (null = no cap
 * for that part); null overall means no constraint.
 * Pockets/facing/drills are NOT capped by this — only the
 * profile tool cuts the outline the gaps were spaced for.
 * The part is layer.part (merged jobs) or the layer-name
 * prefix before "__". */
export function profileCapMm(
  layer: PlanInputLayer,
  profileCaps: Record<string, number | null> | null | undefined,
): number | null {
  if (!profileCaps) return null;
  const key = layer.part ?? layer.layer.split("__", 1)[0]!;
  const cap = profileCaps[key];
  return cap !== null && cap !== undefined ? cap : null;
}

/** The tool for a pocket/slot layer from a candidate endmill
 * set (B24). The largest tool in the set that either fits
 * under fits (overcut 0) or overcuts within the limit — a
 * too-wide tool runs down the channel centreline, cutting
 * into each wall by (dia - width)/2. It is already in the
 * set, so it costs no change, and it is the fastest tool
 * for the layer. A tool narrower than the channel that
 * fails fits is NOT rescued (clearance is a hard rule —
 * only a too-wide tool overcuts). Returns [tool, overcut]
 * or [null, null]. The tool-size cap applies, and the profile cap
 * (B24 kookabus fix — the packed layout's per-part profile-tool
 * limit) applies after it. Neither records anything here: which
 * layers a cap blocks is recomputed at the no-plan error over the
 * FULL standard set (B11), so a layer is named only when no tool
 * fits it under the cap in any combination. Facing never reaches
 * here (its width is the part outline — an overcut there would cut
 * outside the part); callers pass facing layers through the hard
 * fit rule instead. */
export function pickPocketTool(
  emSet: Set<number>,
  emTools: Map<number, PlanTool>,
  minWidthMm: number,
  cap: number | null,
  st: ToolplanSettings,
  profileCap?: number | null,
): [PlanTool | null, number | null] {
  const mw = plausibleMinWidth(minWidthMm) ? minWidthMm : 0;
  const limit = overcutLimitMmPerSide(mw, st);
  let cands = [...emSet].sort((a, b) => b - a).filter(
    (d) => fits(d, mw) || (d > mw && overcutMmPerSide(d, mw) <= limit + 1e-9),
  );
  if (cap !== null) {
    cands = cands.filter((d) => d <= cap + 1e-9);
  }
  if (profileCap !== null && profileCap !== undefined) {
    cands = cands.filter((d) => d <= profileCap + 1e-9);
  }
  if (cands.length === 0) return [null, null];
  const d = cands[0]!;
  return [emTools.get(d)!, overcutMmPerSide(d, mw)];
}

/** The profile-cutting endmill diameter for one part (BRA-16
 * spacing rule): the largest standard endmill that cuts the
 * part's profile / through-cut layers, by the same fit rule
 * the planner uses — an outer profile takes the largest in
 * the set, a through-cut slot takes the largest that fits
 * the slot. The kerf eats one diameter outside the outline,
 * so this is the number the layout spaces by (gap = D_A +
 * D_B + web_min). Returns null when the part has no profile
 * layers or no standard tool fits a through-cut slot — then
 * the packer falls back to gap_mm and the tool plan reports
 * the missing tool (BRA-18). The tool-size cap applies here
 * too (same rule as plan_tools). */
export function profileToolDiameter(
  layers: PlanInputLayer[],
  settings: ToolplanSettings,
  partMinDim?: Record<string, number> | number | null,
): number | null {
  const emSizes = standardEndmillSizesMm(settings);
  let best: number | null = null;
  for (const L of layers) {
    if (L.operation !== "profile") continue;
    const cap = toolCapMm(L, partMinDim, settings);
    let fitting: number[];
    if (isOuterProfile(L)) {
      fitting = emSizes;
    } else {
      // through-cut slot: the tool must fit the slot
      const mw = minWidthMm(L.est);
      fitting = emSizes.filter((d) => fits(d, mw));
    }
    if (cap !== null) fitting = fitting.filter((d) => d <= cap + 1e-9);
    if (fitting.length === 0) return null;
    const d = Math.max(...fitting);
    best = best === null ? d : Math.max(best, d);
  }
  return best;
}

/** Per-part profile endmill diameters from a CHOSEN merged
 * plan (BRA-20): {part_prefix: max profile tool dia in mm}.
 * The plan's layers carry prefixed names (P01_...__PROFILE_
 * THRU), so the part is the text before the first "__". A
 * part with no profile layers in the plan gets no entry (the
 * packer treats it as null — no kerf, gap_mm floor only).
 * This is what the layout spaces by after BRA-20: the tool
 * that actually cuts, not the fit-rule maximum
 * (profileToolDiameter), which bounds every plan from above
 * and reserves wider gaps than the chosen plan needs. */
export function planProfileTools(plan: Plan): Record<string, number> {
  const tools = new Map(plan.tools.map((t) => [t.id, t]));
  const perPart: Record<string, number> = {};
  for (const e of plan.layers) {
    if (e.operation !== "profile") continue;
    const part = e.layer.split("__", 1)[0]!;
    const d = tools.get(e.tool_id)!.dia_mm;
    perPart[part] = Math.max(perPart[part] ?? 0.0, d);
  }
  return perPart;
}

/** Facing fix-up (B16, multi_part.py:609-618 + 640-680): the
 * per-part classifier sized each part's facing layer against
 * its OWN stock thickness, but the merged stock is one board
 * for all parts — the given material's thickness, else the
 * merged suggested thickness, else the tallest part's z_top.
 * So a part's facing excess must be re-derived from the merged
 * stock, in place, before planning: a facing layer present with
 * the wrong excess gets its depths corrected (the DXF outline
 * is the same — only the depths change), a part with no facing
 * layer gets one (its est copied from the part's PROFILE_THRU
 * layer, floor_z the part top), and a facing layer with no
 * excess in the merged stock is dropped. The DXF side is the
 * caller's job: an added layer needs its PROFILE_THRU entities
 * copied under the facing name (copyFacingDxf), a dropped one
 * needs its entities removed. Returns what changed, for the
 * log. mergedStockMm is the merged stock thickness (mm). */
/** Tallest z_top among the parts that have >= 1 layer in the given
 * layer list (the pre-plan CUT set). A layer names its part via its
 * `part` field, else the `PART__LAYER` prefix. A part with zero
 * layers (Bartop P07) is not cut, so it must not set the board —
 * that is the B7 rule applied before the plan exists. Returns null
 * when no part has a layer (a job with no layers at all) — the
 * caller falls back to the tallest part overall.
 *
 * This is the pre-plan projection of the B7 stockTop rule whose
 * post-plan home is lib/execution/stock_top.ts (stockTopMm: max
 * (explicit material, tallest CUT part)). The CUT set here is
 * approximate: a part with a layer is cut unless the planner
 * skips ALL of its layers (a part whose only layers are
 * unplannable pockets — the B3 skip). In practice every layered
 * part carries a PROFILE_THRU, and a profile is never skipped
 * (its tool is capped to fit), so the approximation is exact on
 * every real job. The validator is the backstop: if a part ever
 * were skipped wholesale, the facing depths would mismatch and
 * the job would fail validation rather than cut wrong. It lives
 * here (pipeline) rather than in stock_top.ts because the layer
 * rule forbids pipeline → execution imports — the fix-up call
 * sites are in the pipeline and must price from the same rule
 * the generator reads. */
export function tallestLayeredPartZTop(
  layers: readonly { layer?: unknown; part?: unknown }[],
  parts: readonly { name?: unknown; z_top?: unknown }[],
): number | null {
  const layered = new Set<string>();
  for (const l of layers) {
    if (typeof l.part === "string" && l.part) {
      layered.add(l.part);
    } else if (typeof l.layer === "string") {
      const idx = l.layer.indexOf("__");
      if (idx > 0) layered.add(l.layer.slice(0, idx));
    }
  }
  let max: number | null = null;
  for (const p of parts) {
    if (typeof p.name !== "string" || !layered.has(p.name)) continue;
    if (typeof p.z_top !== "number" || !Number.isFinite(p.z_top)) continue;
    if (max === null || p.z_top > max) max = p.z_top;
  }
  return max;
}

/** The stock top the facing fix-up prices from (B7, M3): the
 * explicit material's thickness when given, else the tallest part
 * with >= 1 layer in the layer list. The suggested material NEVER
 * sets the board (B1) — it is the classifier's suggestion for the
 * full assembly, cut parts or not. The material is a floor, not a
 * ceiling (the same max as stockTopMm): when the given material
 * is thinner than the tallest cut part, the board is the part
 * top, so the fix-up and the generator agree. Falls back to the
 * tallest part overall when no part has a layer, and to 0 when
 * there are no parts. */
export function facingStockTopMm(
  materialThickness: number | null,
  layers: readonly { layer?: unknown; part?: unknown }[],
  parts: readonly { name?: unknown; z_top?: unknown }[],
): number {
  const layered = tallestLayeredPartZTop(layers, parts);
  let tallest = layered;
  if (tallest === null) {
    for (const p of parts) {
      if (typeof p.z_top !== "number" || !Number.isFinite(p.z_top)) continue;
      if (tallest === null || p.z_top > tallest) tallest = p.z_top;
    }
  }
  const board = Math.max(0, tallest ?? 0);
  return materialThickness !== null && Number.isFinite(materialThickness)
    ? Math.max(materialThickness, board)
    : board;
}

export interface FacingFixupLayer {
  layer: string;
  part?: string;
  operation: LayerOperation;
  start_depth: number;
  cut_depth: number;
  floor_z?: number;
  depth_total?: number;
  segment_count: number;
  est: LayerEstimate;
}
export function fixFacingLayers(
  layers: FacingFixupLayer[],
  parts: { name: string; z_top: number }[],
  mergedStockMm: number,
): { corrected: string[]; added: string[]; dropped: string[] } {
  const corrected: string[] = [];
  const added: string[] = [];
  const dropped: string[] = [];
  for (const p of parts) {
    const excess = mergedStockMm - p.z_top;
    const facingName = `${p.name}__FACING`;
    const idx = layers.findIndex((L) => L.layer === facingName);
    if (idx >= 0) {
      const L = layers[idx]!;
      if (excess > 0.01) {
        // Correct the depths (the DXF outline is the same —
        // only the depths change). Reported only when the
        // rounded depth actually moves.
        if (pyRound(excess, 3) !== L.cut_depth) {
          L.cut_depth = pyRound(excess, 3);
          L.depth_total = pyRound(excess, 3);
          L.est = { ...L.est, depth_mm: pyRound(excess, 3) };
          corrected.push(facingName);
        }
      } else if (excess >= -0.01) {
        // B7 (M3): the part top IS the stock top — a zero-depth
        // facing. KEEP the layer at depth 0 (do not drop it):
        // the generator emits a zero-move entry for it and the
        // validator cross-checks its z_bottom against the plan
        // (stockTop − 0 = the part top), so plan, generator, and
        // validator agree. Dropping it would remove the op the
        // toolpaths count and the validator's cross-check for
        // this part — and under the B7 stock rule the tallest
        // cut part ALWAYS has excess 0, so dropping would strip
        // the facing from every tallest part on every job.
        if (L.cut_depth !== 0) {
          L.cut_depth = 0;
          L.depth_total = 0;
          L.est = { ...L.est, depth_mm: 0 };
          corrected.push(facingName);
        }
      } else {
        // The part sits above the merged stock (impossible under
        // the B7 stock rule — the stock is the tallest layered
        // part) — a data error; drop the facing rather than emit
        // a negative one.
        layers.splice(idx, 1);
        dropped.push(facingName);
      }
      continue;
    }
    if (excess <= 0.01) continue;
    const prof = layers.find((L) => L.layer === `${p.name}__PROFILE_THRU`);
    if (prof === undefined) continue;
    const pest = prof.est ?? {};
    // v426descriptorsanitize: the appended facing copies the
    // profile descriptors sanitized — hostile perim/area fall
    // back to the bbox rect/area, an implausible bbox drops
    // (and cannot derive a min_width: inverted read -46).
    // The profile est may be a merged record (area a per-loop
    // sum over a union bbox), so no area <= bbox-area check.
    const pdesc = sanitizeDescriptors(pest, { areaIsLoopSum: true });
    // The width the facing tool must fit: the profile est's
    // min width, else the bbox's narrow side (multi_part.py).
    // No usable width (a degenerate profile outline) means the
    // facing tool cannot be priced — skip the layer rather
    // than emitting an unplannable one.
    let mw = pest.min_width_mm;
    if ((mw === undefined || mw === null) && pdesc.bbox_mm) {
      const b = pdesc.bbox_mm;
      mw = Math.min(b[2] - b[0], b[3] - b[1]);
    }
    if (mw === undefined || mw === null) continue;
    // v426copyarrayguard: guarded sibling copies (see
    // copyTupleRecords) — hostile records copy as absent.
    const edgeYsCopy = copyFiniteNumbers(pest.edge_ys_mm);
    const arcsCopy = copyTupleRecords(pest.contour_arcs);
    const roundJoinsCopy = copyTupleRecords(pest.contour_round_joins);
    const kinkJoinsCopy = copyTupleRecords(pest.contour_kink_joins);
    const outerNotchesCopy = copyTupleRecords(pest.contour_outer_notches);
    const outerChannelsCopy = copyTupleRecords(pest.contour_outer_channels);
    const kinkJoinsOutCopy = copyTupleRecords(pest.contour_kink_joins_out);
    const roundJoinsOutCopy = copyTupleRecords(pest.contour_round_joins_out);
    const outerLobesCopy = copyTupleRecords(pest.contour_outer_lobes);
    const stairTreadsCopy = copyTupleRecords(pest.contour_stair_treads);
    const landRisersCopy = copyTupleRecords(pest.contour_land_risers);
    const arcHooksCopy = copyTupleRecords(pest.contour_arc_hooks);
    const arcMouthsCopy = copyTupleRecords(pest.contour_arc_mouths);
    const bottomNotchesCopy = copyTupleRecords(pest.contour_outer_bottom_notches);
    const arcBitesCopy = copyTupleRecords(pest.contour_arc_bites);
    const facingOutlinesCopy = copyFacingOutlines(pest.facing_outlines_mm);
    layers.push({
      layer: facingName,
      part: p.name,
      operation: "facing",
      start_depth: 0.0,
      cut_depth: pyRound(excess, 3),
      floor_z: pyRound(p.z_top, 3),
      depth_total: pyRound(excess, 3),
      segment_count: prof.segment_count,
      est: {
        area_mm2: pdesc.area_mm2,
        min_width_mm: pyRound(mw, 3),
        depth_mm: pyRound(excess, 3),
        perimeter_mm: pdesc.perimeter_mm,
        bbox_mm: pdesc.bbox_mm,
        loop_count: 1,
        // V4.16 facing-edgeYs: the profile est carries the
        // edgeYs so an appended facing prices its inset lines
        // too (copied, not aliased — the ests are mutated
        // elsewhere). A profile without them prices
        // grid+boundary lines only.
        ...(edgeYsCopy ? { edge_ys_mm: edgeYsCopy } : {}),
        // V4.24 facing contour-shrink: the profile est carries
        // the contour factors so an appended facing prices the
        // generator's contour exactly (copied, not aliased).
        // contour_sharp is checked against undefined, not
        // truthiness — 0 is a valid value (a circle or rounded
        // rect reads 0). A profile without the fields prices
        // the 2π fallback.
        ...(pest.contour_sharp !== undefined ? { contour_sharp: pest.contour_sharp } : {}),
        ...(pest.contour_round !== undefined ? { contour_round: pest.contour_round } : {}),
        ...(arcsCopy ? { contour_arcs: arcsCopy } : {}),
        ...(roundJoinsCopy ? { contour_round_joins: roundJoinsCopy } : {}),
        ...(roundJoinsOutCopy ? { contour_round_joins_out: roundJoinsOutCopy } : {}),
        ...(kinkJoinsCopy ? { contour_kink_joins: kinkJoinsCopy } : {}),
        // v426copyarrayguard: one deep copy (the duplicated
        // shallow spread overwrote it, aliasing entries).
        ...(outerNotchesCopy ? { contour_outer_notches: outerNotchesCopy } : {}),
        ...(outerChannelsCopy ? { contour_outer_channels: outerChannelsCopy } : {}),
        ...(outerLobesCopy ? { contour_outer_lobes: outerLobesCopy } : {}),
        ...(stairTreadsCopy ? { contour_stair_treads: stairTreadsCopy } : {}),
        ...(landRisersCopy ? { contour_land_risers: landRisersCopy } : {}),
        ...(bottomNotchesCopy ? { contour_outer_bottom_notches: bottomNotchesCopy } : {}),
        ...(kinkJoinsOutCopy ? { contour_kink_joins_out: kinkJoinsOutCopy } : {}),
        // V4.26 facingvnotchcopy: the outer V-notch record
        // copies too — the native FACING est carries it
        // (classify.ts), and this was the one facing-relevant
        // contour record the append dropped. Record
        // completeness only today: facing prices inward
        // (estFacing never reads the outer records; their
        // consumer is outerContourPerim via estProfile /
        // estFinish), so the copy is price-neutral — pinned
        // in facing_vnotch_copy.test.ts. Shape-agnostic deep
        // copy (the unequal-V form widens the tuple); a
        // hostile non-array record / entry drops instead of
        // throwing or inventing a record, and an empty
        // record stays absent, matching conditional emission.
        ...(Array.isArray(pest.contour_outer_v_notches) &&
        pest.contour_outer_v_notches.some((r) => Array.isArray(r))
          ? {
              contour_outer_v_notches: pest.contour_outer_v_notches
                .filter((r) => Array.isArray(r))
                .map((r) => [...r] as typeof r),
            }
          : {}),
        ...(pest.contour_inward_max_mm !== undefined ? { contour_inward_max_mm: pest.contour_inward_max_mm } : {}),
        ...(arcHooksCopy ? { contour_arc_hooks: arcHooksCopy } : {}),
        // v426mouthclosedbite fix round: the mouth-closed
        // records ride along too, so an appended facing
        // prices a canonical socket/keyhole mouth exactly
        // instead of the factor bound (copied, not aliased).
        ...(arcMouthsCopy ? { contour_arc_mouths: arcMouthsCopy } : {}),
        ...(arcBitesCopy ? { contour_arc_bites: arcBitesCopy } : {}),
        // V4.26 exitanchor: the profile est carries the
        // facing entry anchor so an appended facing prices
        // its contour start, not its centroid (measured
        // centroid entry error 13.7-52.8 mm). Copied, not
        // aliased, like the contour factors above.
        ...(finitePair(pest.facing_start_mm)
          ? {
              start_mm: [...pest.facing_start_mm] as [number, number],
              ...(finitePair(pest.facing_outward_mm)
                ? { outward_mm: [...pest.facing_outward_mm] as [number, number] }
                : {}),
              ...(finitePair(pest.facing_offset_mm)
                ? { offset_mm: [...pest.facing_offset_mm] as [number, number] }
                : {}),
            }
          : {}),
        // V4.26 facingexitchord: the profile est carries the
        // facing outlines so an appended facing prices its
        // exit at the flown last run end, not the bbox chord
        // (copied deep, not aliased).
        ...(facingOutlinesCopy
          ? { facing_outlines_mm: facingOutlinesCopy }
          : {}),
      },
    });
    added.push(facingName);
  }
  return { corrected, added, dropped };
}

/** Rank tool-set plans for these layers. Returns {"plans":
 * [best, ...up to max_plans], "error": null} or {"plans":
 * [], "error": "..."} when no standard tool can cut a layer.
 * part_min_dim is the smallest footprint dimension per part
 * (float for one part, {prefix: min_dim} for a merged job) —
 * each layer's endmill is capped at max_endmill_ratio of its
 * own part's size. part_z_top is {prefix: z_top} for a merged
 * job (V3.14): the estimators need each part's top to get the
 * clearance air gap right. Single-part callers omit it and
 * the gap defaults to 5 mm, which is exact there. */
/** Hostile vcarve-stat guard (v426descriptorvcarvestats,
 * descriptorfields2 §4.3): the centerline/flat stats are
 * layer-builder measurements carried on the est, so a stored
 * or hand-written job can carry anything in them, and
 * estVCarve charged every term raw — NaN/Infinity in any
 * field poisoned the price, negative feed under-priced, 1e9
 * feed priced 3.3e7 s, 1e9 plunges 1.3e9 s, a string
 * first-depth concatenated ((7*5 + "5") / 10), and a NaN
 * flat_endmill_dia_mm poisoned the flat rate. Caps mirror
 * the descriptor guards: a summed length (feed/across/entry,
 * summed over the layer's loops) is plausible at 0..1e6 mm
 * (the perimeter cap); a count (runs/plunges) is an integer
 * 1..10000 (largest pins: 7 runs, 139 plunges); a summed
 * first/last depth is 0..1000 per run (the depth cap, scaled
 * by the run count it sums over); the flat endmill diameter
 * is 0<dia<=10000 (the min-width cap). Implausible prices
 * the absent-field fallback: a group-defining feed/count
 * drops its group (centerline to the perim term, flat to
 * the area term, boundary/strip to zero), a subordinate
 * depth/across/entry term zeroes alone, and an implausible
 * flat diameter prices the V-bit rates. Zero feed with a
 * positive count stays plausible — the single-point dot
 * is legit measured geometry. */
function plausibleVCarveLength(v: number | undefined): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1e6;
}

function plausibleVCarveCount(v: number | undefined): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 10000;
}

/** A subordinate stat term: its value when plausible under
 * the cap, else 0 — the absent-field price. */
function vcarveStatTerm(v: number | undefined, cap = 1e6): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= cap ? v : 0;
}

/** V-carve cutting-time estimate (V4.16 slice B, flat priced in
 * V4.16 F7). The centerline length is unknowable from the
 * classifier stats, so the outline perimeter stands in for it
 * (conservative — the centerline is shorter than the perimeter)
 * at the V-bit's feed, plus flat clearing:
 * - When the layer builder measured the clearing (flat_feed_mm /
 *   flat_plunges / flat_across_mm, from vcarveFlatStats on the
 *   loops themselves), the price is the clearing the generator
 *   actually runs — the fallback contour family (F4 §4) at the
 *   V-bit's rates, or the endmill raster below: feed at the flat
 *   depth, one plunge per entry from clearance (the clearance air
 *   gap plus the bit's max depth), the vertical rapids back up,
 *   and the horizontal rapids between passes/lines. The first entry's horizontal rapid is
 *   inter-entry travel — priced at the plan level, not here.
 *   (V4.25 F1: when the layer names a flat endmill
 *   (flat_endmill_dia_mm), the raster is the endmill's — feed
 *   and plunge at its rates, stepover-measured stats — and the
 *   boundary term below stays the V-bit's. The strip contours
 *   (flat_strip_feed_mm / flat_strip_plunges /
 *   flat_strip_across_mm, the V-bit strip contours over the band the
 *   endmill cannot reach) is priced at the V-bit's rates
 *   alongside it.)
 * - The inter-section entry rapids (V4.16 F12, vcarve_entry_mm):
 *   the jumps between the sections buildVCarve emits in order,
 *   priced at the rapid rate. E3 never sees them (they are WITHIN
 *   the vcarve entry); only the entry's very first op is E3's.
 * - The flat-boundary pass (V4.16 F10: flat_boundary_feed_mm /
 *   flat_boundary_plunges, from the same stats) is priced whenever
 *   present, independent of the raster: the tip traces the offset
 *   loop once at the flat depth (one plunge down, one up-rapid),
 *   and the sliver case has a boundary pass with no raster lines,
 *   so this term is not gated on the raster. The entry's
 *   horizontal rapid is inter-entry travel, priced at the plan
 *   level, not here.
 * - Otherwise (no measured stats) the old area-based flat term,
 *   gated on the layer being wide (min_width >= bit diameter):
 *   the flat area, roughly the outline area, swept on the
 *   ridge-bounded step (the same rule as vcarveFlatRidgeStepMm
 *   in lib/execution/toolpaths.ts — the estimator mirrors the
 *   generator here, as estPocket mirrors buildPocket). Contour
 *   feed is flat area / step to first order, so the term now
 *   approximates the flown feed; the passes' plunges stay
 *   unpriced on an unmeasured layer.
 * The estimate only ranks plans that all contain the same vcarve
 * layer (a constant offset); the fixture's sim-verify is the
 * real proof. Only called from the vcarve branch, with the
 * pre-check's angle already validated.
 * Level-ceil audit (passeseps §4.2, v426levelceilaudit): no
 * depth/stepdown level count here — stepdown is never read;
 * the run/plunge counts are measured stats from the loops the
 * generator flies, depth enters only continuously via the
 * centerline first/last depths. If a level count is ever
 * added it must go through passes()/ceilEps in lockstep with
 * zLevels; pinned in est_level_ceil_audit.test.ts. */
export function estVCarve(L: PlanInputLayer, tool: PlanTool, st: ToolplanSettings): number {
  L = guardedDescriptorLayer(L);
  const feed = tool.feed_mm_s > 0 ? tool.feed_mm_s : 10;
  const perim = L.est.perimeter_mm ?? 0;
  const e = L.est;
  // Centerline runs (V4.16 F6): when the layer carries the runs'
  // own stats, price them and drop the perim term — the perim
  // over-prices the chain feed (7.85 s vs 3.18 s) and charges no
  // per-run plunge or rapid. Each run costs its feed, one plunge
  // down (gap + first depth) and one up-rapid (gap + last depth),
  // plus the within-loop inter-run rapids. Without the stats, the
  // perim term stays as the fallback.
  const clRuns = plausibleVCarveCount(e.centerline_runs) ? e.centerline_runs : 0;
  let seconds: number;
  if (clRuns > 0 && plausibleVCarveLength(e.centerline_feed_mm)) {
    const gap = clearanceGapMm(L, st);
    const plunge = tool.plunge_mm_s > 0 ? tool.plunge_mm_s : 10;
    seconds = e.centerline_feed_mm / feed;
    seconds += (clRuns * gap + vcarveStatTerm(e.centerline_first_depth_mm, 1000 * clRuns)) / plunge;
    seconds += (clRuns * gap + vcarveStatTerm(e.centerline_last_depth_mm, 1000 * clRuns)) / 50;
    seconds += vcarveStatTerm(e.centerline_across_mm) / 50;
  } else {
    seconds = perim / feed;
  }
  // Inter-section entry rapids (V4.16 F12): the jumps between the
  // sections buildVCarve emits in order (centerline -> raster
  // within a loop, raster -> next loop's centerline), summed in
  // vcarve_entry_mm by the layer builder. E3 never sees them (they
  // are WITHIN the vcarve entry); the entry's very first op is
  // excluded from the sum (E3's domain). Priced at the rapid rate.
  // Added here, before the flat branch, so both return paths below
  // carry it.
  seconds += vcarveStatTerm(e.vcarve_entry_mm) / 50;
  const flatFeed = e.flat_feed_mm;
  const flatPlunges = plausibleVCarveCount(e.flat_plunges) ? e.flat_plunges : 0;
  // Flat-boundary pass (V4.16 F10): priced whenever present,
  // independent of the raster — the sliver case has a boundary pass
  // and no raster lines, so this term stands outside the flat block
  // below. One plunge down (gap + hMax) and one up-rapid per pass;
  // the entry's horizontal rapid is inter-entry travel (E3).
  const bFeed = e.flat_boundary_feed_mm;
  const bPlunges = plausibleVCarveCount(e.flat_boundary_plunges) ? e.flat_boundary_plunges : 0;
  if (bPlunges > 0 && plausibleVCarveLength(bFeed)) {
    const angle = e.vbit_angle_deg!;
    const hMax = (tool.dia_mm / 2) / Math.tan(((angle / 2) * Math.PI) / 180);
    const drop = clearanceGapMm(L, st) + hMax;
    const plunge = tool.plunge_mm_s > 0 ? tool.plunge_mm_s : 10;
    seconds += bFeed / feed;
    seconds += (bPlunges * drop) / plunge;
    seconds += (bPlunges * drop) / 50;
  }
  // Flat strip contours (V4.25 F1 band, F4 contours): the V-bit
  // passes over the band the flat endmill cannot reach, priced at
  // the V-bit's rates — feed at the flat depth, one plunge per
  // entry from clearance, the up-rapids, the horizontal rapids
  // between runs. Priced before the flat block's early return so
  // both rasters are priced; layers without the strip fields
  // price zero for it (the old behaviour — the V-bit raster
  // covered the whole flat).
  const stripFeed = e.flat_strip_feed_mm;
  const stripPlunges = plausibleVCarveCount(e.flat_strip_plunges) ? e.flat_strip_plunges : 0;
  if (stripPlunges > 0 && plausibleVCarveLength(stripFeed)) {
    const angle = e.vbit_angle_deg!;
    const hMax = (tool.dia_mm / 2) / Math.tan(((angle / 2) * Math.PI) / 180);
    const drop = clearanceGapMm(L, st) + hMax;
    const plunge = tool.plunge_mm_s > 0 ? tool.plunge_mm_s : 10;
    seconds += stripFeed / feed;
    seconds += (stripPlunges * drop) / plunge;
    seconds += (stripPlunges * drop) / 50;
    seconds += vcarveStatTerm(e.flat_strip_across_mm) / 50;
  }
  if (flatPlunges > 0 && plausibleVCarveLength(flatFeed)) {
    const angle = e.vbit_angle_deg!;
    const hMax = (tool.dia_mm / 2) / Math.tan(((angle / 2) * Math.PI) / 180);
    const drop = clearanceGapMm(L, st) + hMax;
    const plunge = tool.plunge_mm_s > 0 ? tool.plunge_mm_s : 10;
    // V4.25 F1: the flat raster runs on the flat endmill when the
    // layer names one — price its feed at the endmill's feed and
    // its plunges at the endmill's plunge; without the field the
    // V-bit raster rates stand (an unmeasured / old layer).
    const flatDia = e.flat_endmill_dia_mm;
    const flatTool = plausibleFlatEndmillDia(flatDia, tool.dia_mm) ? makeEndmill(flatDia, st) : null;
    const flatFeedRate = flatTool !== null ? flatTool.feed_mm_s : feed;
    const flatPlungeRate = flatTool !== null && flatTool.plunge_mm_s > 0 ? flatTool.plunge_mm_s : plunge;
    seconds += flatFeed / flatFeedRate;
    seconds += (flatPlunges * drop) / flatPlungeRate;
    seconds += (flatPlunges * drop) / 50;
    seconds += vcarveStatTerm(e.flat_across_mm) / 50;
    return seconds;
  }
  if (minWidthMm(L.est) >= tool.dia_mm && bPlunges === 0) {
    const angle = L.est.vbit_angle_deg!;
    const step = 2 * 0.05 * Math.tan(((angle / 2) * Math.PI) / 180);
    seconds += (L.est.area_mm2 ?? 0) / (step * feed);
  }
  return seconds;
}

/** The pockets no standard endmill admits (B3, V4.25 corpus-b3):
 * too narrow to fit, and overcutting them would exceed the B24
 * limit — so they are SKIPPED, not refused. The admission test is
 * the pick's own predicate (fits, or B24 overcut within the
 * limit) over the FULL standard set: a pocket that fits no tool
 * in any candidate set can never be cut, so it never kills a
 * candidate — the plan covers the cuttable layers and the skip
 * rides on every plan. The tool-size cap is deliberately NOT
 * applied (a pocket the cap alone blocks still refuses the job —
 * V3's rule). A pocket with min_width <= 0 is corrupt, not
 * uncuttable: it is not skipped, so it still refuses. The detail
 * is V3's reason sentence, with the numbers (required overcut vs
 * the limit) and the closest tool's id. */
export function unadmittedPockets(
  layers: PlanInputLayer[],
  emSizes: number[],
  emTools: Map<number, PlanTool>,
  st: ToolplanSettings,
): PlannerSkip[] {
  const out: PlannerSkip[] = [];
  if (emSizes.length === 0) return out;
  const smallest = Math.min(...emSizes);
  const closest = emTools.get(smallest);
  if (!closest) return out;
  for (const L of layers) {
    if (L.operation !== "pocket") continue;
    const mw = minWidthMm(L.est);
    if (!(mw > 0)) continue;
    const admitted = emSizes.some(
      (d) => fits(d, mw) || (d > mw && overcutMmPerSide(d, mw) <= overcutLimitMmPerSide(mw, st) + 1e-9),
    );
    if (admitted) continue;
    out.push({
      layer: L.layer,
      operation: "pocket",
      reason: "no_tool_fits",
      detail:
        `no standard endmill fits: pocket ${pyFormatFixed(mw, 2)} mm wide — ` +
        `smallest standard endmill ${closest.id} needs ` +
        `${pyFormatFixed(overcutMmPerSide(smallest, mw), 3)} mm/side overcut vs ` +
        `${pyFormatFixed(overcutLimitMmPerSide(mw, st), 3)} mm/side limit`,
      min_width_mm: pyRound(mw, 3),
      required_overcut_mm_per_side: pyRound(overcutMmPerSide(smallest, mw), 3),
      overcut_limit_mm_per_side: pyRound(overcutLimitMmPerSide(mw, st), 3),
      closest_tool_id: closest.id,
    });
  }
  return out;
}

/** Neighbour keep-outs from est.outline_segs
 * (v426outlinethread): every part's outer outline as the
 * shared LeadInKeepOut the generator caps against, built
 * once per placed planTools call. A part is UNKNOWN when it
 * has layers but no outer profile carrying valid outline
 * records (stored/old layers, a profile filtered out, a
 * malformed record) — the generator would cap against its
 * footprint rect, which the planner must never price, so an
 * unknown neighbour disables cap pricing (full ramp). The
 * part key is layer.part, else the PART__LAYER prefix, else
 * the single implicit part. */
interface OutlineKeepOuts {
  byPart: Map<string, LeadInKeepOut>;
  unknownParts: Set<string>;
  parts: Set<string>;
}

function outlinePartKey(layer: PlanInputLayer): string {
  if (layer.part !== undefined) return layer.part;
  const at = layer.layer.indexOf("__");
  return at > 0 ? layer.layer.slice(0, at) : "";
}

/** One outline loop's records as geometry segs, or null when
 * any record is malformed (unknown outline — never guessed). */
function outlineLoopSegs(records: OutlineSegRecord[]): Seg[] | null {
  const segs: Seg[] = [];
  const fin = (...vs: number[]) => vs.every((v) => typeof v === "number" && Number.isFinite(v));
  for (const r of records) {
    if (!Array.isArray(r)) return null;
    switch (r[0]) {
      case "L":
        if (r.length !== 5 || !fin(r[1], r[2], r[3], r[4])) return null;
        segs.push({ kind: "line", p1: { x: r[1], y: r[2] }, p2: { x: r[3], y: r[4] } });
        break;
      case "A":
        if (r.length !== 6 || !fin(r[1], r[2], r[3], r[4], r[5]) || r[3] <= 0) return null;
        segs.push({
          kind: "arc",
          c: { x: r[1], y: r[2] },
          r: r[3],
          a0: (r[4] * Math.PI) / 180,
          a1: (r[5] * Math.PI) / 180,
          ccw: true,
        });
        break;
      case "C":
        if (r.length !== 4 || !fin(r[1], r[2], r[3]) || r[3] <= 0) return null;
        // a0 == a1 reads as the full circle in the shared cap
        // geometry (span norm(a1-a0) || TAU).
        segs.push({ kind: "arc", c: { x: r[1], y: r[2] }, r: r[3], a0: 0, a1: 0, ccw: true });
        break;
      case "P": {
        const vs = r.slice(1) as number[];
        if (vs.length < 4 || vs.length % 2 !== 0 || !fin(...vs)) return null;
        for (let i = 0; i + 3 < vs.length; i += 2) {
          segs.push({
            kind: "line",
            p1: { x: vs[i]!, y: vs[i + 1]! },
            p2: { x: vs[i + 2]!, y: vs[i + 3]! },
          });
        }
        break;
      }
      default:
        return null;
    }
  }
  return segs.length ? segs : null;
}

function outlineKeepOuts(layers: PlanInputLayer[]): OutlineKeepOuts {
  const parts = new Set(layers.map(outlinePartKey));
  const loopsByPart = new Map<string, LeadInKeepOut["loops"]>();
  const unknownParts = new Set<string>();
  for (const L of layers) {
    if (L.operation !== "profile" || !isOuterProfile(L)) continue;
    const part = outlinePartKey(L);
    const records = L.est.outline_segs;
    if (!Array.isArray(records) || records.length === 0) {
      unknownParts.add(part);
      continue;
    }
    const loops: LeadInKeepOut["loops"] = [];
    let valid = true;
    for (const loop of records) {
      const segs = Array.isArray(loop) ? outlineLoopSegs(loop) : null;
      if (segs === null) {
        valid = false;
        break;
      }
      const pts: Pt[] = [];
      for (const s of segs) pts.push(...segPoints(s, 2).slice(0, -1));
      loops.push({ segs, pts });
    }
    if (!valid) {
      unknownParts.add(part);
      continue;
    }
    loopsByPart.set(part, [...(loopsByPart.get(part) ?? []), ...loops]);
  }
  for (const part of parts) {
    if (!loopsByPart.has(part)) unknownParts.add(part);
  }
  const byPart = new Map<string, LeadInKeepOut>();
  for (const [part, loops] of loopsByPart) {
    if (unknownParts.has(part)) continue;
    // Exact outline bbox (segment endpoints + arc cardinal
    // extrema in span) — the cap's pre-filter premise, as in
    // the generator's keep-out build.
    const bbox = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const eat = (q: Pt) => {
      bbox.x0 = Math.min(bbox.x0, q.x);
      bbox.y0 = Math.min(bbox.y0, q.y);
      bbox.x1 = Math.max(bbox.x1, q.x);
      bbox.y1 = Math.max(bbox.y1, q.y);
    };
    for (const loop of loops) {
      for (const s of loop.segs) {
        eat(segStart(s));
        eat(segEnd(s));
        if (s.kind === "arc") {
          const span = ((s.a1 - s.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) || 2 * Math.PI;
          for (const cardinal of [0, Math.PI / 2, Math.PI, (3 * Math.PI) / 2]) {
            const rel = ((cardinal - s.a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
            if (rel <= span) {
              eat({ x: s.c.x + s.r * Math.cos(cardinal), y: s.c.y + s.r * Math.sin(cardinal) });
            }
          }
        }
      }
    }
    byPart.set(part, { name: part, rect: bbox, bbox, loops });
  }
  return { byPart, unknownParts, parts };
}

/** The capped lead-in lengths for one outer profile at one
 * diameter — { total, first }: the per-contour cap sum
 * estProfile prices and the first contour's cap entryExit
 * prices — or undefined when the full ramp stands: no
 * anchor, no neighbours, an unknown neighbour outline, or
 * (multi-loop) incomplete/bogus per-contour records. The
 * generator caps each contour separately (buildProfile,
 * own part excluded from the keep-outs); single-loop the
 * cap derives from the entryExit anchor (exit = F +
 * toolR*u, direction u) so estProfile and entryExit price
 * the same approach point, and the generator's start is
 * the offset contour's farthest point, which the anchor
 * models. Multi-loop (v426outlinemultiloopcap) each
 * contour caps from its own est.profile_anchors record,
 * all-or-nothing: loop_count an integer >= 2, one anchor
 * and one outline loop per contour, the first anchor
 * agreeing with start_mm/outward_mm (entryExit's anchor —
 * a disagreement would price the entry from a different
 * contour than the cap), every anchor finite with a
 * non-zero outward. Anything else is a stored/hand record
 * set that cannot prove every contour's cap: full ramp,
 * never guessed, bbox rect never priced. */
function cappedLeadInMm(
  layer: PlanInputLayer,
  diaMm: number,
  keepOuts: OutlineKeepOuts,
): { total: number; first: number } | undefined {
  const startMm = layer.est.start_mm;
  const outward = layer.est.outward_mm;
  if (startMm === undefined || outward === undefined) return undefined;
  const own = outlinePartKey(layer);
  const neighbours = [...keepOuts.byPart.values()].filter((k) => k.name !== own);
  if (neighbours.length === 0) return undefined;
  for (const part of keepOuts.parts) {
    if (part !== own && keepOuts.unknownParts.has(part)) return undefined;
  }
  const toolR = diaMm / 2;
  const rampLen = Math.max(2 * diaMm, 10);
  const capAt = (fx: number, fy: number, ux: number, uy: number): number | undefined => {
    const m = Math.hypot(ux, uy);
    if (!(m > 0) || !Number.isFinite(m)) return undefined;
    const start = { x: fx + toolR * ux, y: fy + toolR * uy };
    if (!Number.isFinite(start.x) || !Number.isFinite(start.y)) return undefined;
    return capLeadIn(start, ux / m, uy / m, rampLen, toolR, neighbours);
  };
  if (layer.est.loop_count !== undefined && !Number.isInteger(layer.est.loop_count)) return undefined;
  if (loopCount(layer) === 1) {
    const cap = capAt(startMm[0], startMm[1], outward[0], outward[1]);
    return cap === undefined ? undefined : { total: cap, first: cap };
  }
  const contours = layer.est.loop_count;
  const anchors = layer.est.profile_anchors;
  const outlines = layer.est.outline_segs;
  if (
    contours === undefined ||
    !Number.isInteger(contours) ||
    contours < 2 ||
    !Array.isArray(anchors) ||
    anchors.length !== contours ||
    !Array.isArray(outlines) ||
    outlines.length !== contours
  ) {
    return undefined;
  }
  const first = anchors[0]!;
  if (
    !Array.isArray(first) ||
    Math.abs(first[0] - startMm[0]) > 0.0015 ||
    Math.abs(first[1] - startMm[1]) > 0.0015 ||
    Math.abs(first[2] - outward[0]) > 0.0015 ||
    Math.abs(first[3] - outward[1]) > 0.0015
  ) {
    return undefined;
  }
  let total = 0;
  let firstCap: number | undefined;
  for (const a of anchors) {
    if (!Array.isArray(a) || a.length !== 4 || !a.every((v) => Number.isFinite(v))) {
      return undefined;
    }
    const cap = capAt(a[0], a[1], a[2], a[3]);
    if (cap === undefined) return undefined;
    if (firstCap === undefined) firstCap = cap;
    total += cap;
  }
  return { total, first: firstCap! };
}

export function planTools(
  layers: PlanInputLayer[],
  settings: ToolplanSettings,
  partMinDim?: Record<string, number> | number | null,
  partZTop?: Record<string, number> | null,
  profileCaps?: Record<string, number | null> | null,
  opts?: {
    /** The layers are placed in sheet frame (post-layout /
     * stored job), so neighbour outlines in est.outline_segs
     * may cap the profile lead-in (v426outlinethread).
     * Default false: pre-layout pre-plans see unplaced local
     * frames and must not read phantom neighbours — the full
     * ramp stands there. */
    placed?: boolean;
  },
): { plans: Plan[]; error: string | null } {
  // plan_tools injects its private keys into its own fresh
  // settings copy — the caller's settings are never mutated.
  const st: ToolplanSettings = { ...settings, tabs: { ...settings.tabs } };
  if (partZTop) st._part_z_top = { ...partZTop };
  // The bore estimator needs the plan's layer set: a bore
  // rapids down only when its depends_on names a pocket layer
  // in the plan. The generator's emitted-set gate is stricter
  // (the pocket must have actually emitted moves in this run);
  // the planner cannot see that, so the estimate is the
  // rapid-down model whenever the dependency is a planned pocket.
  st._layer_names = new Set(layers.map((L) => L.layer));
  st._layer_op = Object.fromEntries(layers.map((L) => [L.layer, L.operation]));
  // Outline threading (v426outlinethread): neighbour
  // keep-outs built once on a placed plan; the capped length
  // is cached per (layer, dia) across candidate sets — the
  // cap is a property of the layout and the diameter, not of
  // the candidate. Unplaced (pre-layout pre-plan): no
  // keep-outs, full ramp everywhere.
  const keepOuts = opts?.placed ? outlineKeepOuts(layers) : null;
  const leadInCache = new Map<
    PlanInputLayer,
    Map<number, { total: number; first: number } | undefined>
  >();
  const leadInFor = (
    L: PlanInputLayer,
    diaMm: number,
  ): { total: number; first: number } | undefined => {
    if (keepOuts === null) return undefined;
    let byDia = leadInCache.get(L);
    if (byDia === undefined) {
      byDia = new Map();
      leadInCache.set(L, byDia);
    }
    if (!byDia.has(diaMm)) byDia.set(diaMm, cappedLeadInMm(L, diaMm, keepOuts));
    return byDia.get(diaMm);
  };
  if (layers.length === 0) {
    return { plans: [], error: "no layers to plan" };
  }
  // V-carve layers (V4.16 slice B): the bit is part of the design —
  // the layer's est carries its angle and diameter (the drill
  // precedent: hole_dia_mm -> drill tool). A vcarve layer naming
  // neither is unplannable: refuse with a named reason, never a
  // guessed 90° (the generator throws the same way). Finite
  // is explicit (v426vbitinfinityprecheck): !(dia > 0) alone
  // admits dia = Infinity, which priced hMax = Infinity.
  for (const L of layers) {
    if (L.operation !== "vcarve") continue;
    const angle = L.est.vbit_angle_deg;
    const dia = L.est.vbit_dia_mm;
    if (typeof angle !== "number" || !Number.isFinite(angle) || !(angle > 0) || angle >= 180 || typeof dia !== "number" || !Number.isFinite(dia) || !(dia > 0)) {
      return { plans: [], error: `vcarve layer ${L.layer} names no usable V-bit (est.vbit_angle_deg / est.vbit_dia_mm) — the bit angle and diameter are part of the engraving design` };
    }
  }

  const emSizes = standardEndmillSizesMm(st);
  const emTools = new Map(emSizes.map((d) => [d, makeEndmill(d, st)]));
  const holeDias = [...new Set(
    layers
      .filter((L) => L.operation === "drill" && L.est.hole_dia_mm)
      .map((L) => pyRound(L.est.hole_dia_mm!, 3)),
  )].sort((a, b) => a - b);
  const drillTools = new Map(holeDias.map((d) => [d, makeDrill(d, st)]));

  // V4.21d: the fluted variant of a plain endmill, for through-cut
  // (profile) layers when the config names a through-cut flute —
  // same diameter, same feeds, so the estimator prices it
  // identically; only the tool identity moves. Null (the default)
  // returns the plain tool, so default plans are byte-identical.
  const fluteTool = (plain: PlanTool): PlanTool =>
    st.through_cut_flute === null || st.through_cut_flute === undefined
      ? plain
      : makeFlutedEndmill(plain.dia_mm, st.through_cut_flute, st);

  // B3: pockets no standard endmill admits are skipped, not
  // refused (see unadmittedPockets). The skip is a property of
  // the layers, not the candidate — every plan carries the same
  // list, and a skipped pocket never kills a candidate.
  const skippedPockets = unadmittedPockets(layers, emSizes, emTools, st);
  const skippedByLayer = new Map(skippedPockets.map((s) => [s.layer, s]));
  const allLayersSkipped = layers.length > 0 && skippedPockets.length === layers.length;

  const hasCutting = layers.some((L) => L.operation === "pocket" || L.operation === "profile");
  // Endmill subsets of size 0..3 (0 only valid when nothing needs one).
  // B24: the set grows 0-2 to 0-3 — the time ranking decides
  // whether a third endmill pays for its change.
  const emSets: Set<number>[] = [];
  for (const r of [0, 1, 2, 3] as const) {
    for (const combo of combinations([...emSizes].sort((a, b) => b - a), r)) {
      if (r === 0 && hasCutting) continue;
      emSets.push(new Set(combo));
    }
  }
  // Per hole diameter: drill it, or bore it. Cap the combinations.
  // The cap is a cliff (v426drillcliff, machinedperf §4.2):
  // every subset up to 4 choice diameters (16 modes, the
  // uncapped maximum; 129 endmill sets x 16 = 2064 candidate
  // slots per call at the default 9 sizes, machined pays it
  // twice per replanJob), only the two extremes above 4
  // (258 slots — a fifth diameter makes planning 8x cheaper
  // in slots and can lose the mixed optimum).
  //
  // A diameter no standard endmill can bore — every size
  // > 0.8*dia (D0.60 at the default sizes), rh <= 0.05 at
  // every fitting size (custom tiny endmills, v426borefallback),
  // or cap-blocked on
  // some layer of that diameter — has no real choice: every
  // mode boring it dies at that layer in every endmill set
  // (the fitting gate below, over a subset of emSizes).
  // Force-drill those and enumerate only the choice
  // diameters. Dead modes are removed and no surviving
  // candidate changes: output is identical at <= 4 diameters,
  // and above 4 the candidate set only grows (the old
  // all-bore extreme was dead whenever a forced diameter
  // exists), so Plan A can only improve — measured infeas5
  // 694.4 -> 358.1, infeas8 1057.8 -> 367.5, both the
  // full-enumeration optimum (drill_cliff_pin.test.ts). The
  // worst case is unchanged: 16 modes / 2064 slots per call.
  const forcedDrillDias = new Set<number>();
  for (const L of layers) {
    if (L.operation !== "drill" || !L.est.hole_dia_mm) continue;
    const dia = L.est.hole_dia_mm;
    const cap = toolCapMm(L, partMinDim, st);
    const boreable = emSizes.some((d) => d <= 0.8 * dia && (dia - d) / 2 > 0.05 && (cap === null || d <= cap + 1e-9));
    if (!boreable) forcedDrillDias.add(pyRound(dia, 3));
  }
  const choiceDias = holeDias.filter((d) => !forcedDrillDias.has(d));
  let drillModes: Set<number>[];
  if (choiceDias.length > 4) {
    drillModes = [new Set(holeDias), new Set(forcedDrillDias)];
  } else {
    drillModes = [];
    for (let r = 0; r <= choiceDias.length; r++) {
      for (const combo of combinations(choiceDias, r)) {
        drillModes.push(new Set([...forcedDrillDias, ...combo]));
      }
    }
  }
  // Decision record (v426drillcliff, not implemented): the
  // remaining choice-diameter cliff. Smoothing above 4 to
  // extremes + singleton + co-singleton modes (2+2n modes)
  // is a superset of today's extremes, so Plan A can only
  // improve, and it captured the full-enumeration result in
  // every measured case (eight_parts Plan C 1014.2 -> 910.8;
  // a synthetic 8-diameter Plan A 590.6 -> 587.8) at linear
  // mode growth — but it is still not exact (a size-2 drill
  // set at 5 diameters is not enumerated) and it moves
  // fallback plans, so it is Brandon's call, with a 16-mode
  // budget truncation to design for large n. Lowering the
  // cap to 3 is rejected on measurement: machined's plans
  // are identical (its optimum is an extreme) but a
  // bore-infeasible diameter at 4 diameters loses exactness
  // (Plan A 328.8 -> 573.1) and the cliff only moves.
  // Full 2^n is rejected: 8 diameters = 33024 slots/call.
  // Residual: holeDias rounds diameters to 3dp but the drill
  // branch below looks up the unrounded dia, so a diameter
  // with >3dp (0.6004) can never drill — bore-infeasible
  // ones then have no valid plan at all. Filed, not fixed
  // here (it changes which plans exist).
  //
  // Multiplier bound + decision record (v426drillmultiplier,
  // drillcliff §4.3): slots/call = emSets(N) x modes, with
  // emSets(N) = C(N,1)+C(N,2)+C(N,3) for N standard sizes
  // (9:129, 12:298, 15:575, 20:1350, 40:10700) and modes
  // capped at 16 by the choice-diameter cliff above; each
  // slot costs O(L) assignment plus up to 2 variants over
  // L entries. Corpus worst is machined (4128 slots and
  // 37152 slot-layers per replanJob); the synthetic worst
  // case N=20 x L=100 x 4 choice dias is 21600 slots and
  // 2.16M slot-layers per call, N=40 is 171200 slots/call.
  // No axis is capped: config validation accepts any count
  // of positive standard sizes (measured N=100) and nothing
  // caps layer count. The exact-preserving part is done:
  // orderEntries no longer rescans/re-derives per pick
  // (was O(L^2) per live variant; now O((L+deps) log L),
  // output identical — drill_multiplier_pin.test.ts).
  // Not implemented, Brandon's call: capping N in config
  // validation (rejects a legitimately large tool library)
  // or a slot budget over emSets x modes that degrades the
  // enumeration past a bound (changes which plans exist
  // and the ranking semantics; the formula above is the
  // budget's terms). Pruning never-picked sizes is
  // rejected as not exact: a size absent from the top
  // plans was still evaluated and lost, and removing live
  // duplicate candidates can move exact-tie dedupe order;
  // the duplicate-work memo is v426machinedperf's
  // (unmerged in the stacked cohort), not duplicated here.

  const maxCorner = st.max_corner_radius_mm ?? null;
  const wantFinish = st.finish_corners ?? true;
  const candidates: Plan[] = [];
  for (const emSet of emSets) {
    for (const drillSet of drillModes) {
      const assigned: AssignedEntry[] = [];
      let ok = true;
      for (const L of layers) {
        const op = L.operation;
        const e = L.est;
        const entry = (tool: PlanTool, kind: AssignedEntry["kind"], note: string, seconds: number, overcut = 0.0): AssignedEntry => ({
          layer: L.layer,
          operation: op,
          tool,
          tool_id: tool.id,
          kind,
          note,
          seconds,
          allowance_mm: 0.0,
          overcut_mm_per_side: overcut,
          depends_on: L.depends_on,
          depends_on_entry: null,
          _L: L,
        });

        if (op === "drill") {
          const dia = e.hole_dia_mm ?? L.diameter ?? 0;
          if (drillSet.has(dia)) {
            const tool = drillTools.get(dia)!;
            assigned.push(entry(tool, "drill", "drill", estDrill(L, tool, st)));
          } else {
            // Bore with the largest endmill in the set that fits
            // inside the hole (needs room to orbit: ratio gate
            // plus the generator's rh > 0.05, v426borefallback).
            let fitting = [...emSet].sort((a, b) => b - a).filter((d) => d <= 0.8 * dia && (dia - d) / 2 > 0.05);
            const cap = toolCapMm(L, partMinDim, st);
            if (cap !== null) {
              fitting = fitting.filter((d) => d <= cap + 1e-9);
            }
            if (fitting.length === 0) {
              ok = false;
              break;
            }
            const tool = emTools.get(fitting[0]!)!;
            assigned.push(entry(
              tool,
              "bore",
              `bore with ${tool.name} (no drill in this plan)`,
              estBore(L, tool, st),
            ));
          }
        } else if (op === "pocket") {
          // B3: no standard endmill admits this pocket — record
          // the skip and move on; it never kills a candidate.
          if (skippedByLayer.has(L.layer)) continue;
          // B24: the pocket takes the largest tool in the set
          // that fits OR overcuts within the limit — a too-wide
          // tool already in the set runs down the channel
          // centreline, cutting into each wall by (dia - width)/2
          // instead of costing a change. The overcut rides on
          // the entry (and the plan, and the report) — never
          // silent.
          const mw = minWidthMm(e);
          const cap = toolCapMm(L, partMinDim, st);
          const [tool, overcut] = pickPocketTool(emSet, emTools, mw, cap, st);
          if (tool === null || overcut === null) {
            ok = false;
            break;
          }
          const note =
            overcut > 0
              ? `overcuts walls by ${pyFormatFixed(overcut, 2)} mm/side (pocket ${pyFormatFixed(mw, 2)} mm wide, ${tool.name}) — avoids a tool change`
              : "largest endmill that fits";
          const filletRc = plausibleFloorFilletRc(L);
          // v426notchgap: a bull-nose finish the true
          // island-wall gap clips on every loop never flies
          // (finish_clipped_by_island) — no pair, the fillet
          // note below names the island gap. A partial clip
          // (v426loopislandplanner) admits the pair: the
          // clean loops' fillet flies and prices per loop,
          // the clipped loop keeps allowance + fillet (note
          // + corner gate). Where the clip would refuse
          // whole, a provable sibling step-edge rescue
          // (rect-fill or shared-step record, unioned in
          // islandFinishClip) admits the pair instead.
          const bnCandidate = filletRc !== null && filletRc > 0 &&
              filletRc < tool.dia_mm / 2.0
            ? makeBullNosePlanTool(tool.dia_mm, filletRc, st)
            : null;
          const clip = islandFinishClip(
            L, tool.dia_mm, layers, bnCandidate?.stepover_mm,
          );
          const clipGap = clip !== null && !clip.partial &&
              clip.rescuedBy === undefined
            ? clip.gapMm
            : null;
          const clipGapLabel = clip !== null && !clip.partial && clip.gapSource === "bbox"
            ? `island bbox gap ${pyFormatFixed(clip.gapMm, 2)} mm (no usable wall_gap_mm)`
            : `island wall gap ${pyFormatFixed(clipGap ?? 0, 2)} mm`;
          if (filletRc !== null && filletRc > 0 && overcut === 0 && filletRc < tool.dia_mm / 2.0 && clipGap === null) {
            // V4.17: the pocket floor is filleted — the flat tool
            // leaves the fillet volume uncut, so the plan carries
            // a bull-nose finish (same diameter, corner radius =
            // the fillet). The finish is in the BASE assignment,
            // not a variant: a flat-only plan would not make the
            // intended part, so every candidate carries it and
            // the single/finish ranking stays apples-to-apples.
            // The bull-nose is NOT in the enumerated endmill sets
            // (it never substitutes for a pocket/profile tool).
            const allow = st.finish_allowance_mm ?? 0.5;
            const area = e.area_mm2 ?? 0;
            const perim = e.perimeter_mm ?? 0;
            const bnTool = bnCandidate!;
            assigned.push({
              ...entry(
                tool,
                "rough",
                `rough, ${pyFormatG(allow, 6)} mm wall allowance (floor fillet R${pyFormatFixed(filletRc, 2)} mm left for the bull-nose finish)`,
                estPocket(L, tool, st, Math.max(0.0, area - perim * meanAllowance(partialAllowanceByLoop(clip, allow), allow)), meanAllowance(partialAllowanceByLoop(clip, allow), allow), overcut, layers),
                overcut,
              ),
              // entry() hardcodes allowance 0 — the rough leaves
              // `allow` on the walls for the finish (as in
              // finishVariant's rough).
              allowance_mm: allow,
              ...(partialAllowanceByLoop(clip, allow)
                ? { allowance_by_loop_mm: partialAllowanceByLoop(clip, allow) }
                : {}),
              // The rough stops rc above the floor: the fillet
              // zone belongs to the finish — a flat rough
              // descending to the floor would cut the fillet
              // away by the wall allowance, and the finish
              // cannot put material back.
              floor_stock_mm: filletRc,
            });
            assigned.push({
              ...entry(
                bnTool,
                "finish",
                `finish pass — floor fillet to R${pyFormatFixed(filletRc, 2)} mm (bull-nose)` +
                  (clip?.partial
                    ? partialClipNote(clip, "the allowance + fillet")
                    : "") +
                  (clip !== null ? rescuedNote(clip) : ""),
                estFinish(L, bnTool, st, layers),
              ),
              ...(clip?.partial
                ? { finish_partial_corner_mm: tool.dia_mm / 2.0 + allow }
                : {}),
              depends_on_entry: assigned.length - 1, // after its rough pass
              depends_on: undefined,
            });
          } else {
            let singleNote = note;
            if (filletRc !== null && filletRc > 0) {
              // No bull-nose finish: the fillet is uncut by this
              // plan — an overcut pocket takes no finish pass,
              // and a fillet at/above the tool radius has no
              // bull-nose of this diameter. The post-processing
              // plan's ball-nose 3D finish is the remaining
              // route; the note names it, never silent.
              singleNote +=
                overcut > 0
                  ? `; floor fillet R${pyFormatFixed(filletRc, 2)} mm NOT cut (overcut pocket takes no finish pass)`
                  : clipGap !== null && filletRc < tool.dia_mm / 2.0
                    ? `; floor fillet R${pyFormatFixed(filletRc, 2)} mm NOT cut (${clipGapLabel} clips a ${pyFormatFixed(tool.dia_mm, 2)} mm finish — the finish ring would not fly)`
                    : `; floor fillet R${pyFormatFixed(filletRc, 2)} mm NOT cut (no bull-nose of this diameter carries it — needs R > ${pyFormatFixed(filletRc, 2)} mm)`;
            }
            assigned.push(entry(tool, "endmill", singleNote, estPocket(L, tool, st, null, 0.0, overcut, layers), overcut));
          }
        } else if (op === "facing") {
          // Facing keeps the HARD fit rule (B24): its width is
          // the part outline, so an overcut here would cut
          // outside the part — the facing tool must fit, full
          // stop. (That is also how F13's step-boundary overcut
          // differs: it cuts into a step that is cut away later,
          // not outside the part.)
          const mw = minWidthMm(e);
          let fitting = [...emSet].sort((a, b) => b - a).filter((d) => fits(d, mw));
          const cap = toolCapMm(L, partMinDim, st);
          if (cap !== null) {
            fitting = fitting.filter((d) => d <= cap + 1e-9);
          }
          if (fitting.length === 0) {
            ok = false;
            break;
          }
          const tool = emTools.get(fitting[0]!)!;
          assigned.push(entry(tool, "endmill", "largest endmill that fits", estPocket(L, tool, st, null, 0.0, 0.0, layers)));
        } else if (op === "profile") {
          const cap = toolCapMm(L, partMinDim, st);
          const pcap = profileCapMm(L, profileCaps);
          if (isOuterProfile(L)) {
            // Outer profile: the largest tool in the set, under
            // the tool-size cap and the packed profile cap (the
            // layout was spaced for the pre-plan's profile tools).
            let fitting = [...emSet].sort((a, b) => b - a);
            if (cap !== null) {
              fitting = fitting.filter((d) => d <= cap + 1e-9);
            }
            if (pcap !== null) {
              fitting = fitting.filter((d) => d <= pcap + 1e-9);
            }
            if (fitting.length === 0) {
              ok = false;
              break;
            }
            // V4.21d: an outer profile IS a through-cut — it takes
            // the fluted variant of the chosen diameter when the
            // config names a through-cut flute.
            const tool = fluteTool(emTools.get(fitting[0]!)!);
            // Thread the capped lead-in lengths to
            // estProfile (per-contour cap sum) here and
            // entryExit via lead_in_mm (first contour's cap)
            // (v426outlinethread + v426outlinemultiloopcap);
            // undefined = full ramp.
            const leadIn = leadInFor(L, tool.dia_mm);
            assigned.push({
              ...entry(tool, "endmill", "largest endmill that fits", estProfile(L, tool, st, 0, 0, leadIn?.total)),
              ...(leadIn !== undefined ? { lead_in_mm: leadIn.first } : {}),
            });
          } else {
            // Through-cut slot: the tool may be overcut like a
            // pocket (B24) — the generator runs the tool down the
            // slot at the overcut-adjusted inward offset (wallOff =
            // toolR - overcut - 0.01, buildProfile), so a too-wide
            // tool overcuts both walls symmetrically by construction
            // -- and the estimator prices that offset contour
            // (estProfile's overcut argument), not the centreline.
            const mw = minWidthMm(e);
            const [plainTool, overcut] = pickPocketTool(emSet, emTools, mw, cap, st, pcap);
            if (plainTool === null || overcut === null) {
              ok = false;
              break;
            }
            // V4.21d: a through-cut slot takes the fluted variant
            // of the chosen diameter when the config names one.
            const tool = fluteTool(plainTool);
            const note =
              overcut > 0
                ? `overcuts walls by ${pyFormatFixed(overcut, 2)} mm/side (slot ${pyFormatFixed(mw, 2)} mm wide, ${tool.name}) — avoids a tool change`
                : "largest endmill that fits";
            assigned.push(entry(tool, "endmill", note, estProfile(L, tool, st, pyRound(overcut, 3)), overcut));
          }
        } else if (op === "vcarve") {
          // The bit comes from the layer's est (see the pre-check
          // above) — the angle is a property of the design, not a
          // planner choice, so there is no tool-set search here:
          // every plan candidate carries the same V-bit for the
          // layer, and its cost is a constant across candidates.
          const tool = makeVBitPlanTool(e.vbit_angle_deg!, e.vbit_dia_mm!, st);
          assigned.push(entry(
            tool,
            "v-bit",
            `V-bit ${e.vbit_angle_deg}° dia ${pyFormatFixed(e.vbit_dia_mm!, 2)} mm`,
            estVCarve(L, tool, st),
          ));
        } else if (op === "finish") {
          // V4.15: a sculpted-surface finish layer. The ball-nose
          // is NOT part of the enumerated endmill sets (it never
          // substitutes for a pocket/profile tool, and no pocket
          // tool substitutes for it) — every candidate plan that
          // has finish layers carries one ball-nose at the
          // configured diameter, and the layer is assigned to it.
          // The footprint must admit the tool: the patch's narrow
          // side has to clear the ball diameter plus 1 mm for the
          // ball to enter and exit without clipping the neighbour
          // — a narrower patch fails the candidate (the classifier
          // already filtered slivers, so this is the narrow-patch
          // case, not a missing layer).
          if (L.surface === undefined) {
            ok = false;
            break;
          }
          const tool = makeBallNosePlanTool(st.ball_nose_dia_mm, st);
          const bb = L.surface.bbox;
          const narrow = Math.min(bb[2] - bb[0], bb[3] - bb[1]);
          if (narrow < tool.dia_mm + 1.0) {
            ok = false;
            break;
          }
          assigned.push(
            entry(
              tool,
              "endmill",
              `ball-nose finish over the sculpted surface (stepover ${pyFormatFixed(tool.stepover_mm, 2)} mm)`,
              estFinishSurface(L, tool, st),
            ),
          );
        } else {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      // B3: a job with nothing cuttable has no plan to cover —
      // no vacuous empty plan. (assigned is empty exactly when
      // every layer is skipped: every other op either assigns
      // or fails the candidate.) The error block below then names
      // the skipped layers as the cause.
      if (assigned.length === 0) continue;
      const variants: ["single" | "finish", AssignedEntry[]][] = [["single", assigned]];
      if (wantFinish) {
        const fin = finishVariant(assigned, emSet, emTools, st, layers);
        if (fin !== null) variants.push(["finish", fin]);
      }
      for (const [variant, entries] of variants) {
        if (maxCorner !== null && maxCorner !== undefined && !cornerGateOk(entries, maxCorner)) {
          continue;
        }
        const [ordered, depWarnings] = orderEntries(entries, (e) => e.tool_id, (e) => e._L.part);
        // E3 (V4.24 slice 7): price the inter-entry travel of
        // this order, net of the nominal first-approach already
        // charged per entry — the estimator charges one nominal
        // 10 mm approach per approach-carrying entry, and the
        // first entry's jump is 0 (the tool starts parked above
        // it), so the net correction is travel_seconds minus one
        // approach per approach-carrying entry. The travel rides
        // in cutting (V3 _build_candidate adds it there), so
        // ranking and totals see it; the plan records it (see
        // Plan.travel_*). The level-1+ spans are within-layer
        // and are never double-counted: the netting touches only
        // the level-0 first approaches.
        const travel = pricedTravelSeconds(ordered);
        const cutting = ordered.reduce((s, e) => s + e.seconds, 0) + travel.travelPricedS;
        // V4.25 F1: a vcarve layer's flat-clearing endmill rides
        // inside the vcarve entry (it is not a plan layer), so the
        // tool sequence for changes/tools splices it in right after
        // its V-bit — the generator switches V-bit -> endmill
        // mid-entry, then the next entry continues from the
        // endmill. A candidate whose next tool IS the flat endmill
        // pays no extra change for it (its profile reuses the bit).
        // v426facingtoolchange: a zero-depth facing flies no move
        // (buildFacing zLevels empty -> zero-move entry), so its
        // tool never loads — a change into/out of it alone is
        // phantom and does not count. Depth authority is the
        // zeroDepthFacingSkips one (est.depth_mm ?? cut_depth);
        // only a finite depth <= 0 is proven zero-move, absent/NaN
        // depth keeps counting. The tool stays in toolsInOrder:
        // the generator and the post look the layer's tool_id up
        // in plan.tools, so dropping it would refuse the job.
        const zeroMoveFacing = (e: AssignedEntry): boolean => {
          if (e.operation !== "facing") return false;
          const depth = e._L.est.depth_mm ?? e._L.cut_depth;
          return typeof depth === "number" && Number.isFinite(depth) && depth <= 0;
        };
        const toolSeq: { tool: PlanTool; counts: boolean }[] = [];
        for (const e of ordered) {
          toolSeq.push({ tool: e.tool, counts: !zeroMoveFacing(e) });
          const dia = e.operation === "vcarve" ? e._L.est.flat_endmill_dia_mm : undefined;
          if (plausibleFlatEndmillDia(dia, e.tool.dia_mm)) toolSeq.push({ tool: makeEndmill(dia, st), counts: true });
        }
        let changes = 0;
        let prev: string | null = null;
        const toolsInOrder: PlanTool[] = [];
        for (const { tool, counts } of toolSeq) {
          if (!toolsInOrder.some((t) => t.id === tool.id)) toolsInOrder.push(tool);
          if (!counts) continue;
          if (prev !== null && tool.id !== prev) changes += 1;
          prev = tool.id;
        }
        candidates.push({
          id: "",
          variant,
          change_seconds: pyRound(changes * st.tool_change_seconds, 1),
          cutting_seconds: pyRound(cutting, 1),
          dependency_warnings: depWarnings,
          finish_pockets: ordered.filter((e) => e.kind === "finish").length,
          layers: ordered.map((e) => ({
            layer: e.layer,
            operation: e.operation,
            kind: e.kind,
            tool_id: e.tool_id,
            seconds: pyRound(e.seconds, 1),
            allowance_mm: e.allowance_mm ?? 0.0,
            overcut_mm_per_side: pyRound(e.overcut_mm_per_side, 3),
            // Only present when the rough stops above the floor
            // (V4.17 bull-nose) — absent keeps other plans
            // byte-identical.
            ...(e.floor_stock_mm ? { floor_stock_mm: pyRound(e.floor_stock_mm, 3) } : {}),
            // Per-loop rough allowance (v426loopislandroughallow):
            // only when set — absent keeps plans byte-identical.
            ...(e.allowance_by_loop_mm
              ? { allowance_by_loop_mm: e.allowance_by_loop_mm.map((v) => pyRound(v, 3)) }
              : {}),
            // F11: only present when the resolved config names a
            // cut direction — absent keeps plans without a
            // configured direction byte-identical (climb by
            // default in the generator).
            ...(st.cut_direction ? { cut_direction: st.cut_direction } : {}),
            tabs: tabsForLayer(e._L, st),
            note: e.note,
          })),
          tool_changes: changes,
          tools: toolsInOrder.map((t, i) => ({ ...t, tool_number: i + 1 })),
          // E3 (V4.24 slice 7): the priced travel rides in
          // cutting_seconds (see above); these fields state the
          // basis — never silent (B24).
          travel_mm: pyRound(travel.travelMm, 1),
          travel_priced_seconds: pyRound(travel.travelPricedS, 1),
          first_entry_approach_seconds: pyRound((travel.firstApproachCount * APPROACH_MM) / RAPID_MM_S, 1),
          // B24: the plan carries the change cost it was ranked
          // under and every deliberate overcut, so the manifest
          // and the report state the basis — never silent.
          tool_change_seconds: st.tool_change_seconds,
          // B3: the same skip list on every plan (a property of
          // the layers, not the candidate).
          skipped: [...skippedPockets],
          overcuts: ordered
            .filter((e) => e.overcut_mm_per_side > 0)
            .map((e) => ({
              layer: e.layer,
              tool_id: e.tool_id,
              overcut_mm_per_side: pyRound(e.overcut_mm_per_side, 3),
              min_width_mm: pyRound(minWidthMm(e._L.est), 3),
            })),
        });
      }
    }
  }
  if (candidates.length === 0) {
    const bad: string[] = [];
    // B11: which layers a cap blocks is recomputed HERE over the
    // FULL standard set — never accumulated across combinations.
    // A layer is cap-blocked only when NO standard tool fits it
    // under the cap in any combination (any single tool appears in
    // some singleton set, so "some combination" is "some standard
    // tool"). The old accumulation named a layer whenever one
    // combination's set held only tools above the cap, even though
    // another set fit it — e.g. POCKET_D6.00 (EM6.35 fits it by
    // _fits and by the 6.35 cap) listed as cap-blocked. Drill,
    // vcarve and finish layers never appear here: a drill layer
    // always has its drill tool, and vcarve/finish carry their own
    // bit — the caps do not apply to them. A layer no tool fits
    // even uncapped is not cap-blocked either; the per-layer
    // no-fit lines below name it.
    const capBlocked: string[] = [];
    const profileCapBlocked: string[] = [];
    for (const L of layers) {
      const op = L.operation;
      if (op === "drill" || op === "vcarve" || op === "finish") continue;
      if (skippedByLayer.has(L.layer)) continue;
      const mw = minWidthMm(L.est);
      const fitsFeature = (d: number): boolean => {
        if (op === "profile" && isOuterProfile(L)) return true;
        if (op === "facing") return fits(d, mw);
        return fits(d, mw) || (d > mw && overcutMmPerSide(d, mw) <= overcutLimitMmPerSide(mw, st) + 1e-9);
      };
      if (!emSizes.some(fitsFeature)) continue;
      const cap = toolCapMm(L, partMinDim, st);
      if (cap !== null && !emSizes.some((d) => fitsFeature(d) && d <= cap + 1e-9)) {
        capBlocked.push(L.layer);
        continue; // the tool cap already rules it out; the profile cap is moot
      }
      if (op === "profile") {
        const pcap = profileCapMm(L, profileCaps);
        if (
          pcap !== null &&
          !emSizes.some((d) => fitsFeature(d) && (cap === null || d <= cap + 1e-9) && d <= pcap + 1e-9)
        ) {
          profileCapBlocked.push(L.layer);
        }
      }
    }
    if (capBlocked.length > 0) {
      const ratio = st.max_endmill_ratio;
      bad.push(
        `tool cap (no endmill over ${pyFormatG(ratio ?? 0, 3)} x the part's smallest side) blocks a tool for: ` +
          [...new Set(capBlocked)].sort().join(", "),
      );
    }
    if (profileCapBlocked.length > 0) {
      // B24 kookabus fix: the packed layout's per-part profile
      // cap blocked a profile tool — the packer spaced the gaps
      // for a smaller tool than any plan can use.
      bad.push(
        `packed profile cap blocks a profile tool for: ` + [...new Set(profileCapBlocked)].sort().join(", "),
      );
    }
    for (const L of layers) {
      // B3: a skipped pocket is never the cause of a still-empty
      // candidate list — it is already recorded as skipped on
      // every plan that exists. The one exception is the
      // all-skipped job (no candidate at all): then the skipped
      // layers ARE the cause, and the error names them.
      if (skippedByLayer.has(L.layer) && !allLayersSkipped) continue;
      if (L.operation === "pocket" || L.operation === "facing") {
        const mw = minWidthMm(L.est);
        // Facing keeps the hard fit rule in the error text too
        // (it never overcuts); a pocket may be rescued by an
        // overcut within the limit.
        const fitsAny =
          L.operation === "facing"
            ? emSizes.some((d) => fits(d, mw))
            : emSizes.some((d) => fits(d, mw) || (d > mw && overcutMmPerSide(d, mw) <= overcutLimitMmPerSide(mw, st) + 1e-9));
        if (!fitsAny) {
          bad.push(
            `${L.layer} (${L.operation} only ${pyFormatFixed(mw, 2)} mm wide — smallest standard endmill is ${pyFormatFixed(Math.min(...emSizes), 2)} mm${L.operation === "pocket" ? `; overcut limit ${pyFormatFixed(overcutLimitMmPerSide(mw, st), 2)} mm/side` : ""})`,
          );
        }
      }
      if (L.operation === "profile" && !isOuterProfile(L)) {
        const mw = minWidthMm(L.est);
        if (!emSizes.some((d) => fits(d, mw) || (d > mw && overcutMmPerSide(d, mw) <= overcutLimitMmPerSide(mw, st) + 1e-9))) {
          bad.push(`${L.layer} (slot only ${pyFormatFixed(mw, 2)} mm wide; overcut limit ${pyFormatFixed(overcutLimitMmPerSide(mw, st), 2)} mm/side)`);
        }
      }
    }
    return {
      plans: [],
      error: bad.length > 0 ? `no standard tool fits: ${bad.join("; ")}` : "no valid tool plan for these layers",
    };
  }
  // V4.17: a floor fillet is part of the intended solid — a plan
  // that leaves it uncut fails sim-verify (the fillet volume
  // reads as extra material), so when any candidate cuts every
  // filleted pocket's fillet, the flat-only candidates are not
  // plans for this part. They would rank first on time alone:
  // the bull-nose finish costs a tool change, and the flat-only
  // plan's saving is the fillet it never cuts. The flat-only
  // fallback survives only when no candidate cuts the fillet
  // (best effort, with the note naming the uncut fillet — the
  // post-processing plan's ball-nose 3D finish is the remaining
  // route). A candidate cuts a fillet when it carries a finish
  // entry for that layer with a bull-nose tool (a flat finish
  // variant's small endmill does not cut it).
  const filletedLayers = layers.filter(
    (L) => L.operation === "pocket" && plausibleFloorFilletRc(L) !== null && !skippedByLayer.has(L.layer),
  );
  if (filletedLayers.length > 0) {
    const cutsFillet = (c: Plan): boolean => {
      const toolsById = new Map(c.tools.map((t) => [t.id, t]));
      return filletedLayers.every((L) =>
        c.layers.some(
          (l) => l.layer === L.layer && l.kind === "finish" && toolsById.get(l.tool_id)?.kind === "bull-nose",
        ),
      );
    };
    const complete = candidates.filter(cutsFillet);
    if (complete.length > 0) candidates.splice(0, candidates.length, ...complete);
  }
  // Dedupe by (tool complement, variant), keep the fastest of
  // each; rank by total. A two-pass plan is never the fastest
  // (extra tool change), so without the guarantee below it
  // would be crowded out by single-pass plans — but it is the
  // plan that buys sharp corners, so the fastest finish variant
  // is always visible.
  const byTools = new Map<string, Plan>();
  for (const c of candidates) {
    const key = JSON.stringify([[...c.tools.map((t) => t.id)].sort(), c.variant]);
    const prev = byTools.get(key);
    // Rank by planTotalSeconds (cutting + change): the change
    // term is an exact multiple of the configured change cost
    // (300 s by default), so this equals Python's
    // round(total, 1) exactly — ranking and dedupe match, with
    // no stored total.
    if (prev === undefined || planTotalSeconds(c) < planTotalSeconds(prev)) byTools.set(key, c);
  }
  const ranked = [...byTools.values()].sort((a, b) => planTotalSeconds(a) - planTotalSeconds(b));
  const plans: Plan[] = [];
  for (let i = 0; i < Math.min(ranked.length, Math.trunc(st.max_plans)); i++) {
    const c = ranked[i]!;
    c.id = String.fromCharCode("A".charCodeAt(0) + i);
    plans.push(c);
  }
  if (plans.length > 0 && !plans.some((p) => p.variant === "finish")) {
    const fin = ranked.find((c) => c.variant === "finish");
    if (fin !== undefined) {
      fin.id = String.fromCharCode("A".charCodeAt(0) + plans.length);
      plans.push(fin);
    }
  }
  return { plans, error: null };
}

/** The chosen plan: the wanted id (uppercased), else the
 * fastest (plans[0]). Null when there are no plans. */
export function choosePlan(plans: Plan[], wantedId?: string | null): Plan | null {
  if (plans.length === 0) return null;
  if (wantedId) {
    for (const p of plans) {
      if (p.id === wantedId.toUpperCase()) return p;
    }
  }
  return plans[0]!;
}

/** The job shape replanJob / planJobLayers read: the layers plus
 * the per-part facts the plan stage derives its arguments from.
 * A stored job.json and the in-memory Job both satisfy it. */
export interface ReplanJobInput {
  layers: (PlanInputLayer & FacingFixupLayer)[];
  parts?: { name: string; footprint_mm: [number, number]; z_top: number }[];
  layout?: { name: string; profile_tool_dia_mm?: number | null }[] | null;
  material?: { thickness: number } | null;
}

export interface PlanJobLayersResult {
  plans: Plan[];
  error: string | null;
  profileCaps: Record<string, number | null>;
  facingFix: { corrected: string[]; added: string[]; dropped: string[] };
  /** The B7 stockTop the facing fix-up priced against
   * (multipart's manifest writer needs it for the zero-depth
   * facing skips). */
  mergedStockMm: number;
}

/** Caller-measured inputs that replace the derivation
 * (v426multipartplan): multipart measures its profile caps on
 * PRE-classify layers before packing (they size the packed
 * gaps; scene layout measures none — profileCaps {} means
 * "no caps", never "derive") and its part min-dims from
 * unrounded bbox footprints, not the rounded footprint_mm.
 * Provided values are used verbatim; absent fields derive as
 * before (stages.plan / replanJob pass no opts). */
export interface PlanJobLayersOptions {
  profileCaps?: Record<string, number | null>;
  partMinDims?: Record<string, number>;
}

/** The plan stage's argument derivation, in ONE place
 * (v424storedplan): settings already resolved by the caller;
 * part min-dims + z-tops from the parts; profile caps from the
 * packed layout, or — a job with no layout stage (single-part
 * CLI) — from the pre-plan's chosen profile tools, falling back
 * to the fit-rule maxima when no merged plan exists (B24: the
 * combined plan must not exceed the packed profile tools, or
 * the packed gaps don't fit — the kookabus failure; without
 * caps the profile takes the largest tool in the set and the
 * plan mis-ranks, machined EM12.70 winning at 857.7 s instead
 * of losing at 696.4 s); facing fix-up against the B7
 * stockTop (material thickness, else tallest layered part —
 * never the suggested thickness, B1/B16); then planTools.
 * Caller-measured opts (multipart's pre-classify caps / bbox
 * min-dims) replace their derivations verbatim. MUTATES layers
 * (the facing fix-up, and the vcarve-stat producer sanitize
 * below) — stages.plan() relies on that; replanJob clones
 * first. */
export function planJobLayers(
  layers: (PlanInputLayer & FacingFixupLayer)[],
  parts: NonNullable<ReplanJobInput["parts"]>,
  layout: ReplanJobInput["layout"],
  materialThicknessMm: number | null,
  settings: ToolplanSettings,
  planId = "",
  opts: PlanJobLayersOptions = {},
): PlanJobLayersResult {
  // Producer sanitize (v426replanproducersanitize): stored /
  // hand-written vcarve stats are cleaned at this seam — the
  // one core stages.plan(), replanJob() (over its clone),
  // multipart's final plan, and the no-layout profile pre-plan
  // below all share — before any pricing, so hostile stats
  // neither price (the estVCarve consumer guard already priced
  // them at the absent fallback; cleaned prices are identical)
  // nor persist into the job/manifest layers plan() writes.
  // Caps/semantics are the shared sanitize module's (one caps
  // table with descriptorproducerstats/producerstatsseams);
  // legit/absent ests are byte-identical, and a second pass
  // over carried layers is a no-op.
  for (const L of layers) sanitizeVCarveStatsInPlace(L.est);
  const partMinDims: Record<string, number> =
    opts.partMinDims ??
    Object.fromEntries(
      parts.map((p) => [p.name, Math.min(p.footprint_mm[0], p.footprint_mm[1])]),
    );
  const partZTops: Record<string, number> = Object.fromEntries(
    parts.map((p) => [p.name, p.z_top]),
  );
  let profileCaps: Record<string, number | null> =
    opts.profileCaps ??
    Object.fromEntries(
      (layout ?? []).map((p) => [p.name, p.profile_tool_dia_mm ?? null]),
    );
  if (
    opts.profileCaps === undefined &&
    Object.keys(profileCaps).length === 0 &&
    layers.length > 0
  ) {
    // No-layout pre-plan for profile caps: gated off the
    // outline cap (placed defaults false — the layers' frame
    // is not proven sheet frame here, v426outlinethread).
    const prePlan = planTools(layers, settings, partMinDims, partZTops);
    if (prePlan.plans.length > 0) {
      const chosenPre = choosePlan(prePlan.plans, planId)!;
      profileCaps = planProfileTools(chosenPre);
      for (const p of parts) {
        if (!(p.name in profileCaps)) profileCaps[p.name] = null;
      }
    } else {
      for (const p of parts) {
        profileCaps[p.name] = profileToolDiameter(
          layers.filter((L) => L.part === p.name),
          settings,
          Math.min(p.footprint_mm[0], p.footprint_mm[1]),
        );
      }
    }
  }
  const mergedStockMm = facingStockTopMm(materialThicknessMm, layers, parts);
  const facingFix = fixFacingLayers(layers, parts, mergedStockMm);
  const toolPlan =
    layers.length > 0
      ? // Final plan: layers are placed in sheet frame
        // (stages plan post-layout, multipart final,
        // replanJob stored/fresh), so neighbour outlines cap
        // the profile lead-in (v426outlinethread).
        planTools(layers, settings, partMinDims, partZTops, profileCaps, { placed: true })
      : { plans: [], error: "no layers" };
  return {
    plans: toolPlan.plans,
    error: toolPlan.error,
    profileCaps,
    facingFix,
    mergedStockMm,
  };
}

/** The canonical re-plan of a stored or fresh job's layers
 * (v424storedplan, F1 §4): planJobLayers over a CLONE, so the
 * input job is never mutated. cfg is the toolplan config the
 * job ran under — for the bench jobs, the preferences toolplan
 * recorded in config_snapshot (tool_change_seconds 120, tabs
 * thickness 1.0; code defaults give a different, wrong recipe).
 *
 * This reproduces a FRESH CLI job's Plan A exactly (all five
 * home-series jobs, battery log §3). It does NOT reproduce the
 * stored bench tool_plans, and nothing can: those are Nov-27
 * cli 2.0.0 Python-era plans (D-drill tools, EM0.50 pockets,
 * pre-B24 overcut eligibility, an older estimator) over layers
 * the current classifier no longer emits. The stored numbers
 * are provenance; the proof recipe is branch-vs-base under
 * this one helper (docs-v4/stages-port.md §Re-plan proof). */
export function replanJob(
  job: ReplanJobInput,
  cfg: ToolplanConfig,
  cutDirection?: CutDirection | null,
  planId = "",
): PlanJobLayersResult {
  const settings = toolplanSettings(cfg, cutDirection);
  return planJobLayers(
    structuredClone(job.layers),
    job.parts ?? [],
    job.layout ?? null,
    job.material !== null && job.material !== undefined ? job.material.thickness : null,
    settings,
    planId,
  );
}

/** Post-processing steps for manifest.txt, from the
 * POST-PROCESS flags: "[PART] POST-PROCESS [method]:
 * <detail> — <step>". Groups identical (method, step)
 * pairs across parts, so the same roundover on two parts is
 * one line with both parts listed. Returns a list of
 * "# post: [method] step (parts)" lines, in first-seen order. */
export function postStepsFromFlags(flags: string[] | null | undefined): string[] {
  const grouped = new Map<string, string[]>();
  const order: [string, string][] = [];
  for (const f of flags ?? []) {
    if (!f.includes("POST-PROCESS [")) continue;
    let part = "";
    if (f.startsWith("[")) part = f.slice(1, f.indexOf("]"));
    const rest = f.split("POST-PROCESS [", 2)[1]!;
    const sep = rest.indexOf("]: ");
    const method = rest.slice(0, sep);
    const detail = rest.slice(sep + 3);
    const dash = detail.indexOf(" — ");
    const step = (dash >= 0 ? detail.slice(dash + 3) : detail).trim();
    if (!step) continue;
    const key = `${method} ${step}`;
    if (!grouped.has(key)) {
      grouped.set(key, []);
      order.push([method, step]);
    }
    const parts = grouped.get(key)!;
    if (part && !parts.includes(part)) parts.push(part);
  }
  const lines: string[] = [];
  for (const [method, step] of order) {
    const parts = grouped.get(`${method} ${step}`)!;
    const suffix = parts.length > 0 ? ` (${parts.join(", ")})` : "";
    lines.push(`# post: [${method}] ${step}${suffix}`);
  }
  return lines;
}

/** One generator skip, as recorded in job.json toolpaths.skipped
 * (lib/execution/toolpaths.ts): the layer, the loop index, the
 * reason string, and the detail naming the mechanism. The detail
 * is load-bearing: the filled-loop case rides under reason
 * "tool_too_large", and only the detail tells it from "no ring
 * fits". */
export interface GeneratorSkip {
  layer: string;
  loop: number;
  reason: string;
  detail: string;
}

/** Distinct generator skips, first-seen order. The section-level
 * list repeats a skip per level entry (kookabus D0.60 carries 8
 * identical "no ring fits"), but the manifest carries each distinct
 * skip once. A missing detail reads as "" (old jobs). */
export function dedupeGeneratorSkips(
  skips: readonly { layer: string; reason: string; detail?: string }[],
): { layer: string; reason: string; detail: string }[] {
  const seen = new Set<string>();
  const out: { layer: string; reason: string; detail: string }[] = [];
  for (const s of skips) {
    const detail = s.detail ?? "";
    const key = `${s.layer}|${s.reason}|${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ layer: s.layer, reason: s.reason, detail });
  }
  return out;
}

/** `# skipped:` lines for the manifest — V3 5da6192's format
 * (`# skipped: <layer>|<reason>`), extended with the detail as a
 * third field. The gadget ignores unknown `#` lines, so old
 * manifests cut exactly as before and old readers ignore the
 * extra field. One per distinct skip, in first-seen order. */
export function skippedManifestLines(
  skips: readonly { layer: string; reason: string; detail?: string }[],
): string[] {
  return dedupeGeneratorSkips(skips).map(
    (s) => `# skipped: ${s.layer}|${s.reason}|${s.detail}`,
  );
}

/** `; skipped:` clauses for the `# plan:` line — V3's format
 * (`; skipped: <layer> — <reason>`), with the detail appended:
 * the plan line is free-form text, and for the filled-loop case
 * the reason alone ("tool_too_large") does not name the mechanism.
 * Returns "" when there is nothing to surface. */
export function skippedPlanClauses(
  skips: readonly { layer: string; reason: string; detail?: string }[],
): string {
  return dedupeGeneratorSkips(skips)
    .map((s) => `; skipped: ${s.layer} — ${s.reason}: ${s.detail}`)
    .join("");
}

/** The `# plan:` line's other `;`-clauses, in the order manifestTxt
 * writes them — a `; skipped:` clause runs until the next one of
 * these (or end of line) when an old surfacing is stripped. */
const PLAN_CLAUSE_KEYWORDS = [
  "overcut",
  "reuse",
  "cap-limited",
  "load-warn",
  "corner",
  "load-rejected",
  "stepdown",
  "one-sided overhang",
  "skipped",
];

/** Rewrite a manifest.txt with the generator skips (V4.24 slice 12g).
 * The manifest is written at plan time, before toolpaths exist, so
 * the toolpaths command applies this after generating toolpaths.
 * Idempotent: any previous skip surfacing is stripped first, so
 * re-running toolpaths reproduces the same manifest. `# skipped:`
 * lines go after the last `# tool:` line (V3's position); the
 * `# plan:` line gains one `; skipped:` clause per distinct skip.
 * A manifest with no `# plan:` line (no plan — so no toolpaths
 * either) is returned unchanged. */
export function addGeneratorSkipsToManifest(
  manifestText: string,
  skips: readonly { layer: string; reason: string; detail?: string }[],
): string {
  const lines = manifestText.split("\n");
  const kept: string[] = [];
  for (const l of lines) {
    if (l.startsWith("# skipped:")) continue;
    kept.push(l);
  }
  const planIdx = kept.findIndex((l) => l.startsWith("# plan:"));
  if (planIdx === -1) return manifestText;
  // Strip any previous `; skipped:` clauses from the plan line:
  // a clause runs to the next `; <known-clause>:` or end of line.
  let planLine = kept[planIdx]!;
  let at = planLine.indexOf("; skipped: ");
  while (at !== -1) {
    let end = planLine.length;
    for (const kw of PLAN_CLAUSE_KEYWORDS) {
      const nxt = planLine.indexOf(`; ${kw}: `, at + 1);
      if (nxt !== -1 && nxt < end) end = nxt;
    }
    planLine = planLine.slice(0, at) + planLine.slice(end);
    at = planLine.indexOf("; skipped: ");
  }
  kept[planIdx] = planLine;
  const distinct = dedupeGeneratorSkips(skips);
  if (distinct.length === 0) return kept.join("\n");
  kept[planIdx] = planLine + skippedPlanClauses(distinct);
  const skipLines = skippedManifestLines(distinct);
  let toolIdx = -1;
  for (let i = 0; i < kept.length; i++) {
    if (kept[i]!.startsWith("# tool:")) toolIdx = i;
  }
  const insertAt = toolIdx === -1 ? planIdx + 1 : toolIdx + 1;
  kept.splice(insertAt, 0, ...skipLines);
  return kept.join("\n");
}

/** Zero-depth facing skips, known at plan time (B7 M3 follow-up).
 * A facing the B7 stock rule keeps at depth 0 (the part top IS
 * the stock top) is emitted by the generator as a zero-move entry
 * carrying a zero_depth skip — and the section-level skipped list
 * (hence the manifest, via updateManifestSkips) carries it too.
 * The plan-time manifest must already carry it, or the manifest
 * changes at toolpaths time and the v25 test 14 byte-identity
 * breaks. The detail is built to match the generator's exactly
 * (buildFacing: `facing ${layer} has no depth (top ${zTop}
 * bottom ${zBot})`, zTop the B7 stockTop, zBot the part top), so
 * the toolpaths-time merge dedupes it to the same single entry.
 * Only facings the plan keeps at depth 0 are listed — a facing
 * with positive depth is cut, not skipped. A layer naming no
 * part belongs to the single implicit part (singleZTop). */
export function zeroDepthFacingSkips(
  layers: readonly PlanInputLayer[],
  stockTop: number,
  parts: readonly { name?: unknown; z_top?: unknown }[],
  singleZTop?: number | null,
): { layer: string; reason: string; detail: string }[] {
  const partTop = new Map<string, number>();
  for (const p of parts) {
    if (typeof p.name === "string" && typeof p.z_top === "number" && Number.isFinite(p.z_top)) {
      partTop.set(p.name, p.z_top);
    }
  }
  const out: { layer: string; reason: string; detail: string }[] = [];
  for (const L of layers) {
    if (L.operation !== "facing") continue;
    const depth = depthMm(L);
    if (depth !== 0) continue;
    // A layer naming an unknown part (the flat single-part
    // presentation strips the prefix) falls back to the single
    // part's top when there is one.
    const top =
      typeof L.part === "string"
        ? (partTop.get(L.part) ?? singleZTop ?? null)
        : (singleZTop ?? null);
    if (top === null) continue;
    out.push({
      layer: L.layer,
      reason: "zero_depth",
      detail: `facing ${L.layer} has no depth (top ${stockTop} bottom ${top})`,
    });
  }
  return out;
}

/** manifest.txt v2: # tool / # tabs / # plan comment lines,
 * then layer|operation|start|cut|part|tool_id|allowance|kind
 * per layer, in cut order. Old gadgets ignore the extra
 * fields (they read fields 1-4; v0.3 reads field 6). Field 7
 * is the wall allowance in mm (rough passes), field 8 the
 * pass kind (rough/finish — the gadget names the two
 * toolpaths on one layer differently). Tabs ride on
 * `# tabs: <layer>|<count>|<length_mm>|<thickness_mm>` lines,
 * one per tabbed profile layer. Post-processing steps ride on
 * `# post: [method] step (parts)` lines, one per unique step.
 * Generator skips (V4.24 slice 12g) ride on `# skipped:`
 * lines plus `; skipped:` clauses on `# plan:` — see
 * addGeneratorSkipsToManifest; the 6th parameter carries them
 * when they are known at generation time. */

/** F13 manifest mirror: `# overcut:` lines for one plan, recomputed
 * from the layer outlines in `ents` with the same geometry core
 * the generator applies to its k=0 ring
 * (lib/geometry/step_overcut.ts, island rule included). One line
 * per pocket layer:
 *   # overcut: <layer>|into=<deep>,...|L:x1,y1,x2,y2,ext|A:x1,y1,x2,y2,cx,cy,r,ext
 * Segment values are the OUTLINE extension the gadget bulges by
 * (tool radius minus the ring's overcut depth, capped by the
 * deeper region's extent), rounded to 3 dp. Rough and finish
 * entries share the layer's vectors, so the gadget applies the
 * overcut once per layer: when both passes fire, the larger
 * extension wins. No line when nothing overcuts, so no-overcut
 * manifests stay byte-identical. */
export function stepOvercutManifestLines(
  plan: Plan,
  layers: PlanInputLayer[],
  ents: DxfEntity[],
): string[] {
  if (!ents.length) return [];
  const loopsByLayer = dxfEntitiesToLoops(ents);
  const byName = new Map(layers.map((L) => [L.layer, L]));
  const tools = new Map(plan.tools.map((t) => [t.id, t]));
  const fmt3 = (v: number): string => {
    const text = pyFormatFixed(v, 3);
    return text === "-0.000" ? "0.000" : text;
  };
  interface OvercutEntry {
    layer: string;
    into: string[];
    maxMm: number;
    segments: string[];
  }
  const byLayer = new Map<string, OvercutEntry>();
  const order: string[] = [];
  for (const entry of plan.layers) {
    const layer = byName.get(entry.layer);
    if (!layer || layer.operation !== "pocket") continue;
    const tool = tools.get(entry.tool_id);
    if (!tool) continue;
    const toolR = tool.dia_mm / 2;
    const outers = groupLoopsByNesting(loopsByLayer.get(layer.layer) ?? []);
    if (!outers.length) continue;
    const deeper: StepDeeperRegion[] = [];
    const samePart = (other: PlanInputLayer): boolean =>
      (other.part ?? null) === (layer.part ?? null);
    for (const other of layers) {
      if (other.layer === layer.layer || !samePart(other)) continue;
      const oloops = loopsByLayer.get(other.layer);
      if (!oloops) continue;
      if (
        other.operation === "pocket" &&
        other.floor_z != null &&
        layer.floor_z != null &&
        other.floor_z < layer.floor_z
      ) {
        deeper.push(...stepDeeperRegions(other.layer, oloops, "pocket"));
      } else if (other.operation === "profile") {
        deeper.push(...stepDeeperRegions(other.layer, oloops, "profile"));
      }
    }
    if (!deeper.length) continue;
    const agg: OvercutEntry = { layer: layer.layer, into: [], maxMm: 0, segments: [] };
    for (const outer of outers) {
      const oc = stepOvercutOffsets(outer.loop, deeper, toolR);
      oc.segs.forEach((seg, i) => {
        const depth = oc.overcutDepth[i]!;
        if (!Number.isFinite(depth)) return;
        const ext = toolR - depth;
        if (ext <= 0.0005) return;
        agg.maxMm = Math.max(agg.maxMm, ext);
        if (seg.kind === "line") {
          agg.segments.push(
            `L:${fmt3(seg.p1.x)},${fmt3(seg.p1.y)},${fmt3(seg.p2.x)},${fmt3(seg.p2.y)},${fmt3(ext)}`,
          );
        } else {
          const a = segStart(seg);
          const b = segEnd(seg);
          agg.segments.push(
            `A:${fmt3(a.x)},${fmt3(a.y)},${fmt3(b.x)},${fmt3(b.y)},${fmt3(seg.c.x)},${fmt3(seg.c.y)},${fmt3(seg.r)},${fmt3(ext)}`,
          );
        }
      });
      if (agg.segments.length) {
        for (const name of oc.into) if (!agg.into.includes(name)) agg.into.push(name);
      }
    }
    if (!agg.segments.length || !agg.into.length) continue;
    const existing = byLayer.get(layer.layer);
    if (!existing) {
      byLayer.set(layer.layer, agg);
      order.push(layer.layer);
    } else if (agg.maxMm > existing.maxMm + 1e-9) {
      byLayer.set(layer.layer, agg);
    } else if (Math.abs(agg.maxMm - existing.maxMm) <= 1e-9) {
      for (const name of agg.into) if (!existing.into.includes(name)) existing.into.push(name);
      for (const seg of agg.segments) if (!existing.segments.includes(seg)) existing.segments.push(seg);
    }
  }
  return order.map((name) => {
    const e = byLayer.get(name)!;
    return `# overcut: ${e.layer}|into=${e.into.join(",")}|${e.segments.join("|")}`;
  });
}

export function manifestTxt(
  plan: Plan,
  layers: PlanInputLayer[],
  dxfName: string,
  st: ToolplanSettings,
  flags?: string[] | null,
  generatorSkipped?: readonly { layer: string; reason: string; detail?: string }[],
  stepOvercutLines?: readonly string[],
): string {
  const byName = new Map(layers.map((L) => [L.layer, L]));
  const lines: string[] = [`# dxf: ${dxfName}`];
  const mins = planTotalSeconds(plan) / 60.0;
  // B24: the # plan line carries the effective change cost and
  // every deliberate overcut, so the file states the basis the
  // plan was ranked under — the gadget reads # tool lines, not
  // this comment, so the text is free-form.
  const rate = plan.tool_change_seconds ?? st.tool_change_seconds;
  let planLine =
    `# plan: ${plan.id} — ${plan.tools.length} tool(s), ${plan.tool_changes} change(s), ` +
    `est ${pyFormatFixed(mins, 1)} min (cutting ${pyFormatFixed(plan.cutting_seconds / 60.0, 1)} + ` +
    `changes ${pyFormatFixed(plan.change_seconds / 60.0, 1)} @ ${pyFormatFixed(rate, 0)} s/change)`;
  for (const oc of plan.overcuts ?? []) {
    planLine += `; overcut: ${oc.layer} ${pyFormatFixed(oc.overcut_mm_per_side, 2)} mm/side with ${oc.tool_id}`;
  }
  planLine += skippedPlanClauses([...(plan.skipped ?? []), ...(generatorSkipped ?? [])]);
  lines.push(planLine);
  for (const t of plan.tools) {
    lines.push(
      `# tool: ${t.id}|${t.kind}|${pyFormatFixed(t.dia_mm, 4)}|${t.tool_number}|` +
        `${pyStrFloat(t.feed_mm_s)}|${pyStrFloat(t.plunge_mm_s)}|${t.spindle_rpm}|` +
        `${pyStrFloat(t.stepdown_mm)}|${pyStrFloat(t.stepover_mm)}`,
    );
  }
  // B3: planner-skipped layers ride on the same `# skipped:`
  // lines as the generator skips, ahead of them (the plan is
  // written before toolpaths exist; updateManifestSkips merges
  // both lists back at toolpaths time).
  lines.push(...skippedManifestLines([...(plan.skipped ?? []), ...(generatorSkipped ?? [])]));
  for (const entry of plan.layers) {
    const L = byName.get(entry.layer)!;
    const tabs = entry.tabs ?? tabsForLayer(L, st);
    if (tabs) {
      lines.push(
        `# tabs: ${L.layer}|${tabs.count}|${pyStrFloat(tabs.length_mm)}|${pyStrFloat(tabs.thickness_mm)}|1`,
      );
    }
  }
  // F13: step-overcut lines ride after the # tabs: lines (V3's
  // position); absent when nothing overcuts.
  if (stepOvercutLines?.length) lines.push(...stepOvercutLines);
  lines.push(...postStepsFromFlags(flags));
  for (const entry of plan.layers) {
    const L = byName.get(entry.layer)!;
    const part = L.part ?? "";
    // B21: a "bore" kind is a blind hole bored as a pocket — the
    // gadget pockets it (create_pocket with a ramp entry), so the
    // operation field says pocket even though the layer is a drill
    // layer in the classifier. The plan entry keeps operation
    // "drill" + kind "bore" for the TS generator.
    const op = entry.kind === "bore" ? "pocket" : L.operation;
    // B22: field 9 is the layer floor's height above the stock
    // bottom (mm); empty when the classifier did not record one,
    // and then the gadget falls back to the baked literals.
    const floorTxt =
      typeof L.floor_z === "number" && Number.isFinite(L.floor_z)
        ? pyFormatFixed(L.floor_z, 3)
        : "";
    lines.push(
      `${L.layer}|${op}|${pyFormatFixed(L.start_depth, 3)}|` +
        `${pyFormatFixed(L.cut_depth, 3)}|${part}|${entry.tool_id}|` +
        `${pyStrFloat(entry.allowance_mm ?? 0.0)}|${entry.kind ?? ""}|${floorTxt}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Markdown lines for report.md: chosen plan, tools, order,
 * and the fallback plans with their time cost. */
export function formatToolPlanReport(toolPlan: { plans: Plan[]; error: string | null }): string[] {
  const out: string[] = [];
  const plans = toolPlan.plans ?? [];
  if (plans.length === 0) {
    out.push(`Tool plan: none — ${toolPlan.error ?? "no plan"}`);
    return out;
  }
  const chosen = plans[0]!;
  let variantNote = "";
  if (chosen.variant === "finish") {
    variantNote =
      ` — two-pass finish on ${chosen.finish_pockets ?? 0} pocket(s) ` +
      `(rough with wall allowance + finish pass)`;
  }
  const rate = chosen.tool_change_seconds ?? 300;
  out.push(
    `Tool plan ${chosen.id} (chosen, fastest estimate): ${chosen.tools.length} tool(s), ` +
      `${chosen.tool_changes} manual change(s), est ${pyFormatFixed(planTotalSeconds(chosen) / 60, 1)} min total ` +
      `(cutting ${pyFormatFixed(chosen.cutting_seconds / 60, 1)} + changes ${pyFormatFixed(chosen.change_seconds / 60, 1)} @ ${pyFormatFixed(rate, 0)} s/change). ` +
      `Times are estimates, not promises.${variantNote}`,
  );
  if ((chosen.travel_mm ?? 0) > 0) {
    out.push(
      `Inter-entry travel (E3): ${pyFormatFixed(chosen.travel_mm ?? 0, 1)} mm at rapid, ` +
        `net ${pyFormatFixed(chosen.travel_priced_seconds ?? 0, 1)} s after ` +
        `${pyFormatFixed(chosen.first_entry_approach_seconds ?? 0, 1)} s of nominal first approaches.`,
    );
  }
  for (const oc of chosen.overcuts ?? []) {
    out.push(
      `Overcut (deliberate — avoids a tool change): ${oc.layer} cut with ${oc.tool_id}, ` +
        `walls overcut by ${pyFormatFixed(oc.overcut_mm_per_side, 2)} mm/side ` +
        `(pocket ${pyFormatFixed(oc.min_width_mm, 2)} mm wide).`,
    );
  }
  // B3: the skipped layers stay uncut by design — one line each,
  // naming the layer and the mechanism, never silent.
  for (const s of chosen.skipped ?? []) {
    out.push(`${s.layer} skipped (stays uncut): ${s.detail}.`);
  }
  for (const w of chosen.dependency_warnings ?? []) {
    out.push(`Cut-order warning: ${w}`);
  }
  for (const t of chosen.tools) {
    out.push(
      `- T${t.tool_number}: ${t.name} — feed ${pyStrFloat(t.feed_mm_s)} mm/s, ` +
        `plunge ${pyStrFloat(t.plunge_mm_s)} mm/s, ${t.spindle_rpm} rpm, ` +
        `stepdown ${pyStrFloat(t.stepdown_mm)} mm` +
        // Only drills peck-drill: a bull-nose (V4.17) or
        // ball-nose shows its stepover, not "peck drilling".
        (t.kind === "drill" ? ", peck drilling" : `, stepover ${pyStrFloat(t.stepover_mm)} mm`),
    );
  }
  out.push("Cut order (tool changes marked):");
  let prev: string | null = null;
  for (const e of chosen.layers) {
    if (prev !== null && e.tool_id !== prev) {
      const t = chosen.tools.find((t) => t.id === e.tool_id)!;
      out.push(`  — change to T${t.tool_number} (${t.name}) —`);
    }
    const tabs = e.tabs;
    const tabsTxt =
      tabs !== null && tabs !== undefined
        ? ` — tabs x${tabs.count} (${pyStrFloat(tabs.length_mm)} x ${pyStrFloat(tabs.thickness_mm)} mm)`
        : "";
    out.push(
      `- ${e.layer} (${e.operation}, ${e.kind}): est ${pyFormatFixed(e.seconds, 0)} s — ${e.note}${tabsTxt}`,
    );
    prev = e.tool_id;
  }
  if (plans.length > 1) {
    out.push("Fallback plans (same DXF, run manifest_plan_<id>.txt instead):");
    for (const p of plans.slice(1)) {
      const tools = p.tools.map((t) => `T${t.tool_number} ${t.name}`).join(", ");
      const variantTxt =
        p.variant === "finish" ? " (two-pass finish — sharper pocket corners)" : "";
      const ocTxt =
        (p.overcuts ?? []).length > 0
          ? " — overcuts: " + (p.overcuts ?? []).map((oc) => `${oc.layer} ${pyFormatFixed(oc.overcut_mm_per_side, 2)} mm/side`).join(", ")
          : "";
      out.push(
        `- Plan ${p.id}${variantTxt}: ${p.tools.length} tool(s), ${p.tool_changes} change(s), ` +
          `est ${pyFormatFixed(planTotalSeconds(p) / 60, 1)} min — ${tools}${ocTxt}`,
      );
    }
  }
  out.push(
    "Review the tools against your VCarve library before cutting — " +
      "the gadget asks you to pick each one from the library, or " +
      "uses the recommendation above if you cancel.",
  );
  return out;
}
