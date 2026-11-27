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
// This file is the CANONICAL definition (types only). The profile
// constructors (makeFlatEndmill, makeBallNose, makeVBit,
// makeBullNose, profileForPlanTool) live in ts/tools.ts today and
// move here in V4.10 when today's TypeScript is unified into the
// library; until then ts/tools.ts is the implementation and this
// file is the type it must conform to. Do not add a second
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

export type ToolProfileKind = "flat" | "ball-nose" | "v-bit" | "bull-nose";

/** A tool profile: the data, plus the two functions the engines
 * call. r(h(r)) == r wherever the profile is defined. */
export interface ToolProfile {
  kind: ToolProfileKind;
  /** Tool diameter in mm (the envelope radius is diameter / 2). */
  diameterMm: number;
  /** V-bit included angle in degrees (v-bit only). */
  angleDeg: number | null;
  /** Bull-nose corner radius in mm (bull-nose only). */
  cornerRadiusMm: number | null;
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
export type InventoryToolKind = "endmill" | "drill" | "ball-nose" | "v-bit" | "bull-nose";

/** One entry in a plan's tool list (job.json tool_plan.plans[].layers[]
 * tool_id resolves to one of these; ts/tools.ts PlanToolIn). */
export interface PlanToolEntry {
  id: string;
  kind: string;
  dia_mm: number;
  /** Ball-nose / bull-nose: present when the inventory records it. */
  corner_radius_mm?: number | null;
  /** V-bit included angle in degrees, when the inventory records it. */
  angle_deg?: number | null;
}

/** Feed/spindle override recorded on an inventory tool. Absent
 * means "use the planner defaults". */
export interface ToolFeeds {
  feed_mm_s: number;
  plunge_mm_s: number;
  spindle_rpm: number;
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
  /** Ball-nose / bull-nose corner radius, when the inventory records it. */
  corner_radius_mm?: number | null;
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
