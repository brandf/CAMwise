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

// ---------------------------------------------------------------- constructors
//
// (Re-homed from ts/tools.ts in V4.10, no logic change.)

function checkDiameter(diameterMm: number): number {
  if (typeof diameterMm !== "number" || !Number.isFinite(diameterMm) || diameterMm <= 0) {
    throw new Error(`tool diameter must be a positive finite number (got ${diameterMm})`);
  }
  return diameterMm;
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

/** V-bit (cone from a sharp tip): r(z) = z * tan(theta/2), so
 * h(r) = r / tan(theta/2). The cone is capped at the stated
 * diameter — beyond it the bit does not exist. */
export function makeVBit(angleDeg: number, diameterMm: number): ToolProfile {
  if (typeof angleDeg !== "number" || !Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg >= 180) {
    throw new Error(`V-bit included angle must be in (0, 180) degrees (got ${angleDeg})`);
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
    throw new Error(`bull-nose corner radius must be in [0, ${R}] mm (got ${cornerRadiusMm})`);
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
    throw new Error("plan tool has no id");
  }
  const dia = tool.dia_mm;
  if (typeof dia !== "number" || !Number.isFinite(dia) || dia <= 0) {
    throw new Error(`plan tool ${tool.id} has no usable dia_mm (got ${dia})`);
  }
  switch (tool.kind) {
    case "endmill":
    case "drill":
      return makeFlatEndmill(dia);
    case "ball-nose":
      return makeBallNose(dia);
    case "v-bit": {
      if (typeof tool.angle_deg !== "number") {
        throw new Error(`plan tool ${tool.id} is a V-bit with no angle_deg recorded`);
      }
      return makeVBit(tool.angle_deg, dia);
    }
    case "bull-nose": {
      if (typeof tool.corner_radius_mm !== "number") {
        throw new Error(`plan tool ${tool.id} is a bull-nose with no corner_radius_mm recorded`);
      }
      return makeBullNose(dia, tool.corner_radius_mm);
    }
    default:
      throw new Error(`plan tool ${tool.id} has unknown kind ${JSON.stringify(tool.kind)} — no profile for it`);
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
