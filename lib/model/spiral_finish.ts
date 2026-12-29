// Spiral finishing for a circular dish / round
// pocket floor (v428spiralfinish) — one definition
// of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the
// generator flies and the sim declares, and a
// hostile record (turns/scallop/raster arithmetic
// wrong, tool not fitting the disc) is no record
// everywhere — named, never guessed.
//
// Verify-first: a blind round pocket censuses as a
// generic pocket cleared adaptive (morph spiral at
// an engagement pitch with an unrecorded tool) — a
// clearing spiral, not a measured finish: no
// centre/radius/stepover/turns/scallop/reversal
// record is named and no config records a finishing
// stepover or ball-nose/endmill finishing tool. A
// spherical dish is sculpted post-process
// (constant-scallop 3D), flowline is trough
// boundaries, waterline steep walls; none finishes
// a flat round floor. This record is the measured
// Archimedean spiral finish for a circular blind
// pocket: per level a helical wall-ring entry
// descending one actual stepdown, then a
// constant-stepover spiral inward (r = path radius
// - stepover * theta / 2pi) crossing the centre
// once, before profile. Scallop: ball-nose
// h = toolR - sqrt(toolR^2 - (stepover/2)^2), flat
// endmill 0 on the flat floor; raster at the same
// stepover carries the same scallop height but
// raster_rows-1 direction reversals against the
// spiral's 0. Centre/radius/depth measured from
// the solid; tool/stepover/stepdown from the
// recorded config/crib ball-nose or endmill only
// (never invented, no silent substitution). A
// bottom record (edge="bottom") flies only side-B
// in a ready flip, mirrored.

/** Tool/record match tolerance (mm). */
export const SPIRALFINISH_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown disc and a
 * neighbour/profile edge (mm). */
export const SPIRALFINISH_MIN_LAND_MM = 1.5;
/** Tool territory: disc diameter / tool dia bounds
 * — wider than one tool (spiral turns exist) but
 * not so wide the recorded tool is a rest tool. */
export const SPIRALFINISH_MIN_DIA_RATIO = 3;
export const SPIRALFINISH_MAX_DIA_RATIO = 20;

export interface SpiralFinishRecord {
  /** "top" opens on the top face; "bottom" opens on
   * the bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Disc centres [x,y], side-A frame; a bottom
   * record mirrors with its layer. Same
   * radius/depth/tool merge into one layer. */
  centres_mm: [number, number][];
  /** Measured disc radius (mm). */
  radius_mm: number;
  /** Measured pocket depth from its opening (mm). */
  depth_mm: number;
  /** Recorded finishing tool kind. */
  tool_kind: "endmill" | "ball-nose";
  /** Recorded tool diameter (mm). */
  tool_dia_mm: number;
  /** Recorded finishing stepover (mm), dia/8..dia/2. */
  stepover_mm: number;
  /** Recorded stepdown (mm), dia/8..dia. */
  stepdown_mm: number;
  /** ceil(depth / stepdown). */
  level_count: number;
  /** depth / level_count. */
  actual_stepdown_mm: number;
  /** Tool-centre path radius at the wall:
   * radius - tool dia/2. */
  path_radius_mm: number;
  /** Spiral turns per level: path_radius / stepover. */
  turns: number;
  /** Archimedean spiral arc length per disc per
   * level (mm), exact integral. */
  spiral_length_mm: number;
  /** Wall-ring length per disc per level (mm):
   * helical entry hypot(2pi*path_radius,
   * actual_stepdown) + flat wall ring
   * 2pi*path_radius at the level (flattening the
   * helical wedge, uniform wall finish). */
  wall_ring_length_mm: number;
  /** discs * levels * (spiral + wall ring) (mm). */
  total_length_mm: number;
  /** Finishing scallop height (mm): ball-nose
   * toolR - sqrt(toolR^2-(stepover/2)^2), endmill 0. */
  scallop_mm: number;
  /** Raster scallop at the same stepover (mm). */
  raster_scallop_mm: number;
  /** Raster rows across the path diameter at the
   * recorded stepover. */
  raster_rows: number;
  /** raster_rows - 1 direction reversals. */
  raster_reversals: number;
  /** Spiral direction reversals per level. */
  spiral_reversals: number;
  /** Centre crossings per level. */
  centre_crossings: number;
  /** Raster chord-sum length per disc per level
   * (mm) at the recorded stepover. */
  raster_length_mm: number;
  /** Nearest disc edge to nearest profile edge. */
  edge_land_mm: number;
}

export function spiralfinishLevels(
  depthMm: number, stepdownMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / stepdownMm - 1e-9));
}

/** Archimedean spiral arc length, r from pathRadius
 * to 0 at radial pitch stepover per turn. */
export function spiralfinishSpiralLengthMm(
  pathRadiusMm: number, stepoverMm: number,
): number {
  const a = stepoverMm / (2 * Math.PI);
  const th = (2 * Math.PI * pathRadiusMm) / stepoverMm;
  return (a / 2) * (th * Math.sqrt(th * th + 1) + Math.asinh(th));
}

export function spiralfinishScallopMm(
  toolKind: string, toolDiaMm: number, stepoverMm: number,
): number {
  if (toolKind !== "ball-nose") return 0;
  const r = toolDiaMm / 2;
  return r - Math.sqrt(Math.max(0, r * r - (stepoverMm / 2) ** 2));
}

export function spiralfinishRasterRows(
  pathRadiusMm: number, stepoverMm: number,
): number {
  return Math.floor((2 * pathRadiusMm) / stepoverMm + 1e-9) + 1;
}

/** Raster chord sum: rows at y = -pathRadius +
 * k*stepover while inside the path disc. */
export function spiralfinishRasterLengthMm(
  pathRadiusMm: number, stepoverMm: number,
): number {
  let s = 0;
  for (let y = -pathRadiusMm; y <= pathRadiusMm + 1e-9; y += stepoverMm) {
    s += 2 * Math.sqrt(Math.max(0, pathRadiusMm ** 2 - y * y));
  }
  return s;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateSpiralFinishRecord(
  value: unknown,
): { record: SpiralFinishRecord } | { error: string } {
  const err = (m: string) => ({ error: `spiralfinish record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (r.edge !== "top" && r.edge !== "bottom") {
    return err(`edge ${JSON.stringify(r.edge)} is not top/bottom`);
  }
  if (r.tool_kind !== "endmill" && r.tool_kind !== "ball-nose") {
    return err(
      `tool kind ${JSON.stringify(r.tool_kind)} is not endmill/ball-nose`);
  }
  if (!Array.isArray(r.centres_mm) || r.centres_mm.length === 0 ||
      !r.centres_mm.every((s) => Array.isArray(s) && s.length === 2 &&
        s.every(finite))) {
    return err("centres_mm is not a non-empty centre list");
  }
  const nums = [
    "radius_mm", "depth_mm", "tool_dia_mm", "stepover_mm",
    "stepdown_mm", "actual_stepdown_mm", "path_radius_mm",
    "turns", "spiral_length_mm", "wall_ring_length_mm",
    "total_length_mm", "scallop_mm", "raster_scallop_mm",
    "raster_length_mm", "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  for (const k of [
    "level_count", "raster_rows", "raster_reversals",
    "spiral_reversals", "centre_crossings",
  ] as const) {
    if (!Number.isInteger(r[k]) || (r[k] as number) < 0) {
      return err(`${k} is not a non-negative integer`);
    }
  }
  const rec = r as unknown as SpiralFinishRecord;
  const R = rec.radius_mm;
  const D = rec.tool_dia_mm;
  if (!(R >= 8 && R <= 110)) return err(`disc radius ${R} mm outside territory 8..110`);
  if (!(rec.depth_mm >= 1 && rec.depth_mm <= 60)) {
    return err(`pocket depth ${rec.depth_mm} mm outside territory 1..60`);
  }
  if (!(D >= 2 && D <= 25)) return err(`tool dia ${D} mm outside territory 2..25`);
  const ratio = (2 * R) / D;
  if (!(ratio >= SPIRALFINISH_MIN_DIA_RATIO - 0.01 &&
        ratio <= SPIRALFINISH_MAX_DIA_RATIO + 0.01)) {
    return err(
      `disc diameter/tool dia ${ratio.toFixed(2)} outside spiralfinish ` +
      `territory ${SPIRALFINISH_MIN_DIA_RATIO}..` +
      `${SPIRALFINISH_MAX_DIA_RATIO} (tool too large leaves no spiral ` +
      `room, too small is a rest tool)`);
  }
  if (Math.abs(rec.path_radius_mm - (R - D / 2)) > 0.05) {
    return err(
      `path radius ${rec.path_radius_mm} != radius - tool dia/2 ` +
      `${(R - D / 2).toFixed(3)}`);
  }
  if (!(rec.stepover_mm >= D / 8 - 0.01 &&
        rec.stepover_mm <= D / 2 + 0.01)) {
    return err(`stepover ${rec.stepover_mm} mm outside dia/8..dia/2`);
  }
  if (!(rec.stepdown_mm >= D / 8 - 0.01 && rec.stepdown_mm <= D + 0.01)) {
    return err(`stepdown ${rec.stepdown_mm} mm outside dia/8..dia`);
  }
  const levels = spiralfinishLevels(rec.depth_mm, rec.stepdown_mm);
  if (rec.level_count !== levels) {
    return err(`level count ${rec.level_count} != ceil(depth/stepdown) ${levels}`);
  }
  if (Math.abs(rec.actual_stepdown_mm -
        rec.depth_mm / rec.level_count) > 0.01) {
    return err(
      `actual stepdown ${rec.actual_stepdown_mm} != depth/levels ` +
      `${(rec.depth_mm / rec.level_count).toFixed(3)}`);
  }
  const turns = rec.path_radius_mm / rec.stepover_mm;
  if (Math.abs(rec.turns - turns) > 0.01) {
    return err(`turns ${rec.turns} != path radius/stepover ${turns.toFixed(3)}`);
  }
  const spiral = spiralfinishSpiralLengthMm(
    rec.path_radius_mm, rec.stepover_mm);
  if (Math.abs(rec.spiral_length_mm - spiral) > 0.5) {
    return err(
      `spiral length ${rec.spiral_length_mm} mm != Archimedean integral ` +
      `${spiral.toFixed(3)} mm`);
  }
  const wall = Math.hypot(
    2 * Math.PI * rec.path_radius_mm, rec.actual_stepdown_mm) +
    2 * Math.PI * rec.path_radius_mm;
  if (Math.abs(rec.wall_ring_length_mm - wall) > 0.1) {
    return err(
      `wall ring length ${rec.wall_ring_length_mm} mm != helical ring ` +
      `${wall.toFixed(3)} mm`);
  }
  const total = rec.centres_mm.length * rec.level_count *
    (rec.spiral_length_mm + rec.wall_ring_length_mm);
  if (Math.abs(rec.total_length_mm - total) > 1) {
    return err(
      `total length ${rec.total_length_mm} != discs x levels x ` +
      `(spiral + wall ring) ${total.toFixed(3)}`);
  }
  const scallop = spiralfinishScallopMm(
    rec.tool_kind, D, rec.stepover_mm);
  if (Math.abs(rec.scallop_mm - scallop) > 0.001) {
    return err(
      `scallop ${rec.scallop_mm} mm != ${rec.tool_kind} scallop at ` +
      `stepover ${rec.stepover_mm} mm: ${scallop.toFixed(4)} mm`);
  }
  if (Math.abs(rec.raster_scallop_mm - scallop) > 0.001) {
    return err(
      `raster scallop ${rec.raster_scallop_mm} mm != scallop at the ` +
      `same stepover ${scallop.toFixed(4)} mm`);
  }
  const rows = spiralfinishRasterRows(
    rec.path_radius_mm, rec.stepover_mm);
  if (rec.raster_rows !== rows) {
    return err(`raster rows ${rec.raster_rows} != measured rows ${rows}`);
  }
  if (rec.raster_reversals !== rows - 1) {
    return err(
      `raster reversals ${rec.raster_reversals} != rows - 1 ${rows - 1}`);
  }
  if (rec.spiral_reversals !== 0) {
    return err(`spiral reversals ${rec.spiral_reversals} != 0`);
  }
  if (rec.centre_crossings !== 1) {
    return err(`centre crossings ${rec.centre_crossings} != 1`);
  }
  const raster = spiralfinishRasterLengthMm(
    rec.path_radius_mm, rec.stepover_mm);
  if (Math.abs(rec.raster_length_mm - raster) > 0.5) {
    return err(
      `raster length ${rec.raster_length_mm} mm != chord sum ` +
      `${raster.toFixed(3)} mm`);
  }
  if (!(rec.edge_land_mm >= SPIRALFINISH_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${SPIRALFINISH_MIN_LAND_MM}`);
  }
  return { record: rec };
}
