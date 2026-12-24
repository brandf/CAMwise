// Feeds/speeds by material class (v428feedsspeeds, TLb).
//
// Before this slice feeds were planner defaults only: the
// diameter formula in toolplan cribRates (feed min(30,
// max(8, 5*dia)), spindle from settings) whatever the sheet
// was — jatoba and plywood planned identically, and
// `material` in config is stock dimensions (WxDxT), not a
// material. Pro CAM derives RPM/feed from chipload per
// material; this is the agentic-first form: the agent derives
// from labelled chipload defaults, flags every unproven
// number, and never invents Brandon's proven feeds (held data
// stays labelled default until he records it).
//
// Derivation (rotating cutters — endmill/ball-nose/bull-nose/
// V-bit; drills keep crib/config/formula, an endmill chipload
// table is not a drill table):
//   RPM  = surface_speed / (pi * dia), clamped to the machine
//          spindle range
//   feed = chipload_effective * flutes_assumed * RPM_clamped
// chipload_effective scales the class chipload (recorded at
// the 6.35 mm reference diameter) by clamp(dia/6.35, 0.25,
// 1.5): a 0.5 mm bit cannot take a 1/4in chipload, a 1/2in
// bit can take more. Feed clamps at the machine feed max.
// Every clamp is NAMED on the tool (feeds_derivation.clamps)
// — never silent. Flute count is an assumption (the crib
// records flute direction, not count): 2, labelled
// flutes_assumed on every derivation.
//
// Precedence (toolplan cribRates): per-tool config override
// > global config > crib feeds > material-derived > planner
// formula. No material_class configured = no derivation =
// byte-identical planner-default plans. A chipload recorded
// in config (toolplan.chipload_mm) replaces the default table
// value for that class; a chipload explicitly removed
// ({hardwood: null}) refuses feeds_speeds_missing_chipload —
// a missing chipload is never silently invented. An unknown
// material class refuses by name, listing the known classes.
//
// The default table is conservative router practice for a
// trim-router spindle, NOT measured on Brandon's Foreman and
// NOT his proven feeds — provenance says so on every tool it
// touches. Machine limits default to the Foreman's published
// numbers (the masso post's: Makita RT0701C 10000-30000 rpm,
// X/Y rapid 10160 mm/min as the cutting-feed ceiling);
// toolplan.machine_limits replaces them for another machine.
import { CamwiseError } from "./errors.ts";

export const MATERIAL_CLASSES = ["softwood", "hardwood", "ply", "mdf", "acrylic"] as const;
export type MaterialClass = (typeof MATERIAL_CLASSES)[number];

export function isMaterialClass(v: unknown): v is MaterialClass {
  return typeof v === "string" && (MATERIAL_CLASSES as readonly string[]).includes(v);
}

export interface ChiploadDefault {
  /** Chipload at the 6.35 mm reference diameter, mm/tooth. */
  chipload_mm: number;
  /** Target surface speed, m/min — sets RPM per diameter. */
  surface_speed_m_min: number;
  provenance: string;
}

const DEFAULT_PROVENANCE =
  "default chipload table (unproven — conservative router practice, " +
  "not measured on this machine and not recorded proven feeds; " +
  "record toolplan.chipload_mm or per-tool feeds to replace it)";

/** The shipped chipload defaults. Labelled defaults, never
 * proven feeds/speeds. */
export const DEFAULT_CHIPLOAD_MM: Record<MaterialClass, ChiploadDefault> = {
  softwood: { chipload_mm: 0.15, surface_speed_m_min: 400, provenance: DEFAULT_PROVENANCE },
  hardwood: { chipload_mm: 0.1, surface_speed_m_min: 300, provenance: DEFAULT_PROVENANCE },
  ply: { chipload_mm: 0.12, surface_speed_m_min: 350, provenance: DEFAULT_PROVENANCE },
  mdf: { chipload_mm: 0.12, surface_speed_m_min: 350, provenance: DEFAULT_PROVENANCE },
  acrylic: { chipload_mm: 0.08, surface_speed_m_min: 250, provenance: DEFAULT_PROVENANCE },
};

export interface MachineLimits {
  min_spindle_rpm: number;
  max_spindle_rpm: number;
  max_feed_mm_s: number;
}

/** Onefinity Elite Foreman limits (masso post, published
 * numbers): Makita RT0701C trim router 10000-30000 rpm;
 * cutting-feed ceiling = X/Y rapid 10160 mm/min. */
export const FOREMAN_LIMITS: MachineLimits = {
  min_spindle_rpm: 10000,
  max_spindle_rpm: 30000,
  max_feed_mm_s: 10160 / 60,
};

/** Config chipload overrides: class -> recorded chipload
 * (mm/tooth at 6.35 mm reference), or null = explicitly
 * removed (derivation for that class refuses by name). */
export type ChiploadOverrides = Partial<Record<MaterialClass, number | null>>;

/** One named clamp applied during derivation. */
export interface FeedsClamp {
  field: "spindle_rpm" | "feed_mm_s";
  limit: "spindle_min" | "spindle_max" | "feed_max";
  derived: number;
  clamped_to: number;
}

/** The derivation record carried on a plan tool (and the
 * setup packet) when material-derived values supplied its
 * feed and/or spindle. Absent = nothing derived. */
export interface FeedsDerivation {
  material_class: MaterialClass;
  /** Effective chipload at this tool's diameter, mm/tooth. */
  chipload_mm: number;
  chipload_source: "default" | "config";
  surface_speed_m_min: number;
  flutes_assumed: number;
  provenance: string;
  clamps: FeedsClamp[];
}

export interface DerivedFeedsSpeeds extends FeedsDerivation {
  spindle_rpm: number;
  feed_mm_s: number;
}

const REFERENCE_DIA_MM = 6.35;
export const ASSUMED_FLUTES = 2;

type Fail = (message: string) => never;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
const round2 = (x: number) => Math.round(x * 100) / 100;
const round4 = (x: number) => Math.round(x * 10000) / 10000;

/** Validate a material_class value (shared by config-file
 * validation and hand-built settings; `fail` maps the refusal
 * onto the caller's error name). Null/absent = no derivation. */
export function validateMaterialClass(value: unknown, where: string, fail: Fail): MaterialClass | null {
  if (value === null || value === undefined) return null;
  if (!isMaterialClass(value)) {
    fail(
      `${where}: 'material_class' ${JSON.stringify(value)} is not a known material class — ` +
        `expected one of ${MATERIAL_CLASSES.join(", ")} (or null for planner-default feeds); ` +
        `an unknown material is refused, never silently defaulted`,
    );
  }
  return value as MaterialClass;
}

/** Validate toolplan.chipload_mm overrides. */
export function validateChiploadOverrides(value: unknown, where: string, fail: Fail): ChiploadOverrides {
  if (value === null || value === undefined) return {};
  if (!isObj(value)) fail(`${where}: 'chipload_mm' must be an object keyed by material class`);
  const out: ChiploadOverrides = {};
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!isMaterialClass(key)) {
      fail(
        `${where}: 'chipload_mm' names unknown material class ${JSON.stringify(key)} — ` +
          `expected one of ${MATERIAL_CLASSES.join(", ")}`,
      );
    }
    const v = (value as Record<string, unknown>)[key];
    if (v !== null && !(isNum(v) && v > 0)) {
      fail(
        `${where}: 'chipload_mm.${key}' must be a positive number (mm/tooth at 6.35 mm) ` +
          `or null (explicitly removed), got ${JSON.stringify(v)}`,
      );
    }
    out[key] = v as number | null;
  }
  return out;
}

const LIMIT_KEYS = new Set(["min_spindle_rpm", "max_spindle_rpm", "max_feed_mm_s"]);

/** Validate toolplan.machine_limits; absent fields keep the
 * Foreman defaults. */
export function validateMachineLimits(value: unknown, where: string, fail: Fail): MachineLimits {
  const out: MachineLimits = { ...FOREMAN_LIMITS };
  if (value === null || value === undefined) return out;
  if (!isObj(value)) fail(`${where}: 'machine_limits' must be an object`);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!LIMIT_KEYS.has(key)) {
      fail(
        `${where}: 'machine_limits' unknown key ${JSON.stringify(key)} — ` +
          `expected min_spindle_rpm, max_spindle_rpm, max_feed_mm_s`,
      );
    }
    const v = (value as Record<string, unknown>)[key];
    if (!(isNum(v) && v > 0)) {
      fail(`${where}: 'machine_limits.${key}' must be a positive number, got ${JSON.stringify(v)}`);
    }
    out[key as keyof MachineLimits] = v as number;
  }
  if (out.min_spindle_rpm >= out.max_spindle_rpm) {
    fail(
      `${where}: 'machine_limits' min_spindle_rpm ${out.min_spindle_rpm} must be below ` +
        `max_spindle_rpm ${out.max_spindle_rpm}`,
    );
  }
  return out;
}

/** Resolve the feeds/speeds config trio, refusing by name
 * (feeds_speeds_unknown_material / feeds_speeds_missing_chipload
 * / config_error for malformed overrides) before any planning.
 * The missing-chipload refusal fires here, at settings time,
 * not midway through a plan. */
export function resolveFeedsSpeedsConfig(cfg: {
  material_class?: unknown;
  chipload_mm?: unknown;
  machine_limits?: unknown;
}): {
  material_class: MaterialClass | null;
  chipload_mm: ChiploadOverrides;
  machine_limits: MachineLimits;
} {
  const materialClass = validateMaterialClass(cfg.material_class, "toolplan", (m) => {
    throw new CamwiseError("feeds_speeds_unknown_material", m, 1);
  });
  const chipload = validateChiploadOverrides(cfg.chipload_mm, "toolplan", (m) => {
    throw new CamwiseError("config_error", m, 1);
  });
  const limits = validateMachineLimits(cfg.machine_limits, "toolplan", (m) => {
    throw new CamwiseError("config_error", m, 1);
  });
  if (materialClass !== null && chipload[materialClass] === null) {
    throw new CamwiseError(
      "feeds_speeds_missing_chipload",
      `toolplan.material_class is ${JSON.stringify(materialClass)} but toolplan.chipload_mm ` +
        `explicitly removes its chipload (null) — no chipload is invented; record a chipload ` +
        `for ${materialClass} or choose another material_class`,
      1,
    );
  }
  return { material_class: materialClass, chipload_mm: chipload, machine_limits: limits };
}

/** Derive RPM/feed for one tool diameter in one material
 * class. `spindleOverrideRpm`: when config/crib already fixed
 * the spindle, the derived feed follows the ACTUAL spindle
 * (chipload held), and no spindle clamp is recorded. */
export function deriveFeedsSpeeds(
  diaMm: number,
  materialClass: MaterialClass,
  chiploadOverrides: ChiploadOverrides = {},
  limits: MachineLimits = FOREMAN_LIMITS,
  spindleOverrideRpm?: number,
): DerivedFeedsSpeeds {
  if (!isMaterialClass(materialClass)) {
    throw new CamwiseError(
      "feeds_speeds_unknown_material",
      `material_class ${JSON.stringify(materialClass)} is not a known material class — ` +
        `expected one of ${MATERIAL_CLASSES.join(", ")}`,
      1,
    );
  }
  if (!(isNum(diaMm) && diaMm > 0)) {
    throw new Error(`tool diameter must be a positive finite number (got ${diaMm})`);
  }
  const recorded = chiploadOverrides[materialClass];
  if (recorded === null) {
    throw new CamwiseError(
      "feeds_speeds_missing_chipload",
      `no chipload for material_class ${JSON.stringify(materialClass)} — ` +
        `toolplan.chipload_mm explicitly removes it (null); no chipload is invented`,
      1,
    );
  }
  const table = DEFAULT_CHIPLOAD_MM[materialClass];
  const chiploadSource = recorded !== undefined ? "config" : "default";
  const baseChipload = recorded ?? table.chipload_mm;
  const scale = Math.min(1.5, Math.max(0.25, diaMm / REFERENCE_DIA_MM));
  const chipload = baseChipload * scale;

  const clamps: FeedsClamp[] = [];
  let spindle: number;
  if (spindleOverrideRpm !== undefined) {
    spindle = spindleOverrideRpm;
  } else {
    const derivedRpm = (table.surface_speed_m_min * 1000) / (Math.PI * diaMm);
    spindle = Math.min(limits.max_spindle_rpm, Math.max(limits.min_spindle_rpm, derivedRpm));
    if (spindle !== derivedRpm) {
      clamps.push({
        field: "spindle_rpm",
        limit: derivedRpm > limits.max_spindle_rpm ? "spindle_max" : "spindle_min",
        derived: Math.round(derivedRpm),
        clamped_to: Math.round(spindle),
      });
    }
    spindle = Math.round(spindle);
  }
  const derivedFeed = (chipload * ASSUMED_FLUTES * spindle) / 60;
  let feed = derivedFeed;
  if (feed > limits.max_feed_mm_s) {
    feed = limits.max_feed_mm_s;
    clamps.push({
      field: "feed_mm_s",
      limit: "feed_max",
      derived: round2(derivedFeed),
      clamped_to: round2(feed),
    });
  }
  return {
    material_class: materialClass,
    chipload_mm: round4(chipload),
    chipload_source: chiploadSource,
    surface_speed_m_min: table.surface_speed_m_min,
    flutes_assumed: ASSUMED_FLUTES,
    provenance:
      chiploadSource === "config"
        ? "recorded chipload (toolplan.chipload_mm); surface speed from the class table (unproven)"
        : table.provenance,
    clamps,
    spindle_rpm: spindle,
    feed_mm_s: feed,
  };
}

/** Default cap on the adaptive chip-thinning feed-up
 * multiplier (v428chipthinning, ADc): the derived factor
 * grows without bound as engagement -> 0, so it is clamped
 * at x2 unless toolplan.adaptive_feed_up_max names another
 * cap (>= 1; 1 = feed-up off). */
export const DEFAULT_ADAPTIVE_FEED_UP_MAX = 2;

/** Chip-thinning feed factor (v428chipthinning, ADc): at
 * radial engagement ae < D/2 the max chip thickness scales
 * as sin(engagement angle) = 2*sqrt(r(1-r)), r = ae/D, so
 * restoring the full-width chip load multiplies the feed by
 * 1/(2*sqrt(r(1-r))) — r=0.4 x1.021, r=0.25 x1.155,
 * r=0.1 x1.667. At r >= 0.5 there is no thinning (x1).
 * Clamped to `cap` (default DEFAULT_ADAPTIVE_FEED_UP_MAX);
 * hostile inputs (non-finite, ae <= 0, D <= 0, cap < 1)
 * derive no feed-up (x1) here — the config validator and
 * the generator refuse a hostile cap by name before this
 * is reached on a real plan. */
export function chipThinningFeedFactor(
  engagementMm: number,
  diaMm: number,
  cap: number = DEFAULT_ADAPTIVE_FEED_UP_MAX,
): number {
  if (!Number.isFinite(engagementMm) || !Number.isFinite(diaMm) ||
      !Number.isFinite(cap) || engagementMm <= 0 || diaMm <= 0 || cap < 1)
    return 1;
  const r = engagementMm / diaMm;
  if (r >= 0.5) return 1;
  return Math.min(cap, 1 / (2 * Math.sqrt(r * (1 - r))));
}
