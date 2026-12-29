// Plunge roughing for deep pockets
// (v428plungeroughing) — one definition of the
// measured record and its validation, consumed by
// the classifier, the planner, the generator, the
// layout translation, and the sim alike. Never fork
// these rules: a record the classifier emits is
// exactly the record the generator flies and the sim
// checks, and a hostile record (grid/pitch/overlap/
// allowance arithmetic wrong, allowance or overlap
// outside the measured band, tool outside territory)
// is no record everywhere — named, never guessed.
//
// Verify-first: a deep blind pocket is cleared
// laterally (adaptive morph / raster rings) for the
// full depth, loading the tool sideways the whole
// way down; axial engagement is unmeasured as a
// roughing strategy. Adaptive clearing controls
// lateral engagement, trochoidalslot flies slot
// loops, rampentry measures the entry angle then
// clears laterally, helicalbore helices a round
// bore, flatland/spiral finish floors — none bulks
// a deep cavity axially. This record is the measured
// plunge rough: an axial plunge grid inside the
// pocket (centres inset tool radius + wall allowance
// from every wall, pitch at most the recorded pitch
// so neighbouring discs overlap by overlap_mm),
// plunging to floor + floor allowance, then the
// finish sequence (wall-ring levels at the finish
// stepdown + floor raster at the finish stepover)
// removes the allowance and the inter-plunge cusps.
// Pocket footprint/depth measured from the solid;
// tool/pitch/allowances from the recorded config/
// crib endmill only (never invented, no silent
// substitution). A bottom record (edge="bottom")
// flies only side-B in a ready flip, mirrored.

/** Tool/record match tolerance (mm). */
export const PLUNGEROUGHING_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown pocket and a
 * neighbour/profile edge (mm). */
export const PLUNGEROUGHING_MIN_LAND_MM = 1.5;
/** Deep-pocket territory: depth floor (mm) — below
 * this lateral clearing is not the deep-cavity
 * problem plunge roughing solves. */
export const PLUNGEROUGHING_MIN_DEPTH_MM = 12;
export const PLUNGEROUGHING_MAX_DEPTH_MM = 60;
/** Depth/tool-dia floor: the cavity is deep
 * relative to the recorded tool. */
export const PLUNGEROUGHING_MIN_DEPTH_DIA_RATIO = 1.5;
/** Pocket aspect below the trochoidal slot floor. */
export const PLUNGEROUGHING_MAX_ASPECT = 3;
/** Pocket width / tool dia bounds. */
export const PLUNGEROUGHING_MIN_WIDTH_RATIO = 3;
export const PLUNGEROUGHING_MAX_WIDTH_RATIO = 16;
/** Recorded pitch band as a fraction of tool dia:
 * overlap at least 15% of dia, at most 60%. */
export const PLUNGEROUGHING_MIN_PITCH_FRACTION = 0.4;
export const PLUNGEROUGHING_MAX_PITCH_FRACTION = 0.85;
/** Default pitch fraction when none is recorded. */
export const PLUNGEROUGHING_DEFAULT_PITCH_FRACTION = 0.7;
/** Wall/floor allowance band (mm). */
export const PLUNGEROUGHING_MIN_ALLOWANCE_MM = 0.3;
export const PLUNGEROUGHING_MAX_ALLOWANCE_MM = 2.0;
export const PLUNGEROUGHING_DEFAULT_ALLOWANCE_MM = 0.8;

export interface PlungeRoughingRecord {
  /** "top" opens on the top face; "bottom" opens on
   * the bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Pocket rectangles [x0,y0,x1,y1], side-A frame; a
   * bottom record mirrors with its layer. Same
   * width/depth/tool/grid merge into one layer. */
  pockets_mm: [number, number, number, number][];
  /** Measured pocket width (short side, mm). */
  pocket_width_mm: number;
  /** Measured pocket length (long side of the
   * longest pocket, mm). */
  pocket_length_mm: number;
  /** Measured pocket depth from its opening (mm). */
  pocket_depth_mm: number;
  /** Recorded endmill diameter (mm). */
  tool_dia_mm: number;
  /** Recorded (or default 0.7*dia) nominal grid
   * pitch (mm), 0.4..0.85 dia. Actual pitches never
   * exceed it. */
  pitch_mm: number;
  /** Actual pitch along the pocket length (mm):
   * length span / (grid_cols - 1). */
  pitch_length_mm: number;
  /** Actual pitch along the pocket width (mm). */
  pitch_width_mm: number;
  /** Grid columns along the length (per pocket). */
  grid_cols: number;
  /** Grid rows along the width (per pocket). */
  grid_rows: number;
  /** Total plunges: pockets x cols x rows. */
  plunge_count: number;
  /** Centre inset from every wall (mm):
   * tool radius + wall allowance. */
  grid_inset_mm: number;
  /** Neighbouring-disc overlap (mm):
   * dia - max(actual pitch). */
  overlap_mm: number;
  /** overlap / dia. */
  overlap_ratio: number;
  /** Stock left on the walls for the finish (mm),
   * 0.3..2.0. */
  wall_allowance_mm: number;
  /** Stock left on the floor for the finish (mm),
   * 0.3..2.0. */
  floor_allowance_mm: number;
  /** Plunge depth from the opening (mm):
   * pocket depth - floor allowance. */
  plunge_depth_mm: number;
  /** pocket depth / tool dia. */
  depth_dia_ratio: number;
  /** Finish wall-ring stepdown (mm): dia/2. */
  finish_stepdown_mm: number;
  /** ceil(depth / finish stepdown). */
  finish_level_count: number;
  /** depth / finish_level_count. */
  finish_actual_stepdown_mm: number;
  /** Finish floor-raster stepover (mm): dia/2. */
  finish_stepover_mm: number;
  /** Floor raster rows across the width (per
   * pocket): intervals of at most finish stepover
   * over width - dia, plus one. */
  floor_raster_rows: number;
  /** Nearest pocket edge to nearest profile edge. */
  edge_land_mm: number;
}

/** Grid count along one pocket side: centres inset
 * grid_inset from both walls, actual pitch at most
 * the recorded pitch. */
export function plungeroughingGridCount(
  sideMm: number, insetMm: number, pitchMm: number,
): number {
  const span = sideMm - 2 * insetMm;
  if (!(span > 0)) return 0;
  return Math.ceil(span / pitchMm - 1e-9) + 1;
}

export function plungeroughingFinishLevels(
  depthMm: number, stepdownMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / stepdownMm - 1e-9));
}

/** Floor raster rows across the pocket width. */
export function plungeroughingFloorRows(
  widthMm: number, diaMm: number, stepoverMm: number,
): number {
  const span = widthMm - diaMm;
  if (!(span > 0)) return 1;
  return Math.ceil(span / stepoverMm - 1e-9) + 1;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validatePlungeRoughingRecord(
  value: unknown,
): { record: PlungeRoughingRecord } | { error: string } {
  const err = (m: string) => ({ error: `plungeroughing record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (r.edge !== "top" && r.edge !== "bottom") {
    return err(`edge ${JSON.stringify(r.edge)} is not top/bottom`);
  }
  if (!Array.isArray(r.pockets_mm) || r.pockets_mm.length === 0 ||
      !r.pockets_mm.every((s) => Array.isArray(s) && s.length === 4 &&
        s.every(finite) && s[2] > s[0] && s[3] > s[1])) {
    return err("pockets_mm is not a non-empty pocket rectangle list");
  }
  const nums = [
    "pocket_width_mm", "pocket_length_mm", "pocket_depth_mm",
    "tool_dia_mm", "pitch_mm", "pitch_length_mm", "pitch_width_mm",
    "grid_inset_mm", "overlap_mm", "overlap_ratio",
    "wall_allowance_mm", "floor_allowance_mm", "plunge_depth_mm",
    "depth_dia_ratio", "finish_stepdown_mm",
    "finish_actual_stepdown_mm", "finish_stepover_mm", "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  for (const k of ["grid_cols", "grid_rows", "plunge_count",
                   "finish_level_count", "floor_raster_rows"] as const) {
    if (!Number.isInteger(r[k]) || (r[k] as number) < 1) {
      return err(`${k} is not a positive integer`);
    }
  }
  const rec = r as unknown as PlungeRoughingRecord;
  const W = rec.pocket_width_mm;
  const D = rec.tool_dia_mm;
  if (!(W >= 8 && W <= 220)) return err(`pocket width ${W} mm outside territory 8..220`);
  if (!(rec.pocket_length_mm >= W && rec.pocket_length_mm <= 220)) {
    return err(`pocket length ${rec.pocket_length_mm} mm outside territory width..220`);
  }
  if (!(rec.pocket_depth_mm >= PLUNGEROUGHING_MIN_DEPTH_MM &&
        rec.pocket_depth_mm <= PLUNGEROUGHING_MAX_DEPTH_MM)) {
    return err(
      `pocket depth ${rec.pocket_depth_mm} mm outside deep territory ` +
      `${PLUNGEROUGHING_MIN_DEPTH_MM}..${PLUNGEROUGHING_MAX_DEPTH_MM} ` +
      `(shallow pockets clear laterally)`);
  }
  if (!(D >= 2 && D <= 25)) return err(`tool dia ${D} mm outside territory 2..25`);
  const widthRatio = W / D;
  if (!(widthRatio >= PLUNGEROUGHING_MIN_WIDTH_RATIO - 0.01 &&
        widthRatio <= PLUNGEROUGHING_MAX_WIDTH_RATIO + 0.01)) {
    return err(
      `pocket width/tool dia ${widthRatio.toFixed(2)} outside ` +
      `plungeroughing territory ${PLUNGEROUGHING_MIN_WIDTH_RATIO}..` +
      `${PLUNGEROUGHING_MAX_WIDTH_RATIO} (tool too large leaves no grid, ` +
      `too small is a rest tool)`);
  }
  const depthRatio = rec.pocket_depth_mm / D;
  if (depthRatio < PLUNGEROUGHING_MIN_DEPTH_DIA_RATIO - 0.01) {
    return err(
      `depth/tool dia ${depthRatio.toFixed(2)} below deep territory ` +
      `${PLUNGEROUGHING_MIN_DEPTH_DIA_RATIO}`);
  }
  if (Math.abs(rec.depth_dia_ratio - depthRatio) > 0.01) {
    return err(
      `depth/dia ratio ${rec.depth_dia_ratio} != depth/dia ` +
      `${depthRatio.toFixed(3)}`);
  }
  let maxLength = 0;
  for (const s of rec.pockets_mm) {
    const dx = s[2] - s[0];
    const dy = s[3] - s[1];
    const w = Math.min(dx, dy);
    const len = Math.max(dx, dy);
    if (Math.abs(w - W) > 0.05) {
      return err(`pocket rect ${JSON.stringify(s)} width ${w.toFixed(2)} != pocket width ${W}`);
    }
    const aspect = len / w;
    if (!(aspect < PLUNGEROUGHING_MAX_ASPECT + 0.01)) {
      return err(
        `pocket aspect ${aspect.toFixed(2)} at/above plungeroughing ` +
        `territory < ${PLUNGEROUGHING_MAX_ASPECT} (slot territory)`);
    }
    maxLength = Math.max(maxLength, len);
  }
  if (Math.abs(rec.pocket_length_mm - maxLength) > 0.05) {
    return err(`pocket length ${rec.pocket_length_mm} != longest pocket ${maxLength.toFixed(2)}`);
  }
  for (const [name, v] of [
    ["wall allowance", rec.wall_allowance_mm],
    ["floor allowance", rec.floor_allowance_mm],
  ] as const) {
    if (!(v >= PLUNGEROUGHING_MIN_ALLOWANCE_MM - 0.001 &&
          v <= PLUNGEROUGHING_MAX_ALLOWANCE_MM + 0.001)) {
      return err(
        `${name} ${v} mm outside measured band ` +
        `${PLUNGEROUGHING_MIN_ALLOWANCE_MM}..` +
        `${PLUNGEROUGHING_MAX_ALLOWANCE_MM}`);
    }
  }
  const inset = D / 2 + rec.wall_allowance_mm;
  if (Math.abs(rec.grid_inset_mm - inset) > 0.01) {
    return err(
      `grid inset ${rec.grid_inset_mm} mm != tool radius + wall ` +
      `allowance ${inset.toFixed(3)} mm`);
  }
  const pitchFrac = rec.pitch_mm / D;
  if (!(pitchFrac >= PLUNGEROUGHING_MIN_PITCH_FRACTION - 0.01 &&
        pitchFrac <= PLUNGEROUGHING_MAX_PITCH_FRACTION + 0.01)) {
    return err(
      `pitch ${rec.pitch_mm} mm is ${pitchFrac.toFixed(2)} of tool dia, ` +
      `outside measured band ${PLUNGEROUGHING_MIN_PITCH_FRACTION}..` +
      `${PLUNGEROUGHING_MAX_PITCH_FRACTION} dia (overlap band)`);
  }
  const cols = plungeroughingGridCount(
    rec.pocket_length_mm, inset, rec.pitch_mm);
  const rows = plungeroughingGridCount(W, inset, rec.pitch_mm);
  if (rec.grid_cols !== cols || rec.grid_rows !== rows) {
    return err(
      `grid ${rec.grid_cols}x${rec.grid_rows} != measured grid ` +
      `${cols}x${rows} at pitch ${rec.pitch_mm} mm inset ${inset} mm`);
  }
  if (cols < 2 || rows < 2) {
    return err(`grid ${cols}x${rows} is not a plunge grid (need >= 2x2)`);
  }
  const pitchLength =
    (rec.pocket_length_mm - 2 * inset) / (cols - 1);
  const pitchWidth = (W - 2 * inset) / (rows - 1);
  if (Math.abs(rec.pitch_length_mm - pitchLength) > 0.01) {
    return err(
      `pitch along length ${rec.pitch_length_mm} mm != measured ` +
      `${pitchLength.toFixed(3)} mm`);
  }
  if (Math.abs(rec.pitch_width_mm - pitchWidth) > 0.01) {
    return err(
      `pitch along width ${rec.pitch_width_mm} mm != measured ` +
      `${pitchWidth.toFixed(3)} mm`);
  }
  const overlap = D - Math.max(pitchLength, pitchWidth);
  if (Math.abs(rec.overlap_mm - overlap) > 0.01) {
    return err(
      `overlap ${rec.overlap_mm} mm != dia - max pitch ` +
      `${overlap.toFixed(3)} mm`);
  }
  if (!(overlap > 0)) {
    return err(`overlap ${overlap.toFixed(3)} mm leaves uncut webs between plunges`);
  }
  if (Math.abs(rec.overlap_ratio - overlap / D) > 0.01) {
    return err(
      `overlap ratio ${rec.overlap_ratio} != overlap/dia ` +
      `${(overlap / D).toFixed(3)}`);
  }
  const plunges = rec.pockets_mm.length * cols * rows;
  if (rec.plunge_count !== plunges) {
    return err(
      `plunge count ${rec.plunge_count} != pockets x grid ${plunges}`);
  }
  if (Math.abs(rec.plunge_depth_mm -
        (rec.pocket_depth_mm - rec.floor_allowance_mm)) > 0.01) {
    return err(
      `plunge depth ${rec.plunge_depth_mm} mm != pocket depth - floor ` +
      `allowance ${(rec.pocket_depth_mm - rec.floor_allowance_mm).toFixed(3)} mm`);
  }
  if (Math.abs(rec.finish_stepdown_mm - D / 2) > 0.01) {
    return err(`finish stepdown ${rec.finish_stepdown_mm} mm != dia/2 ${D / 2}`);
  }
  const levels = plungeroughingFinishLevels(
    rec.pocket_depth_mm, rec.finish_stepdown_mm);
  if (rec.finish_level_count !== levels) {
    return err(
      `finish level count ${rec.finish_level_count} != ` +
      `ceil(depth/stepdown) ${levels}`);
  }
  if (Math.abs(rec.finish_actual_stepdown_mm -
        rec.pocket_depth_mm / levels) > 0.01) {
    return err(
      `finish actual stepdown ${rec.finish_actual_stepdown_mm} mm != ` +
      `depth/levels ${(rec.pocket_depth_mm / levels).toFixed(3)} mm`);
  }
  if (Math.abs(rec.finish_stepover_mm - D / 2) > 0.01) {
    return err(`finish stepover ${rec.finish_stepover_mm} mm != dia/2 ${D / 2}`);
  }
  const floorRows = plungeroughingFloorRows(W, D, rec.finish_stepover_mm);
  if (rec.floor_raster_rows !== floorRows) {
    return err(
      `floor raster rows ${rec.floor_raster_rows} != measured ${floorRows}`);
  }
  if (!(rec.edge_land_mm >= PLUNGEROUGHING_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${PLUNGEROUGHING_MIN_LAND_MM}`);
  }
  return { record: rec };
}
