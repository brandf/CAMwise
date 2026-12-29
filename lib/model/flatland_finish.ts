// Horizontal flat-area (flatland) finishing of
// terraced flat floors (v428flatlandfinish) — one
// definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the side-B synthesis,
// and the sim alike. Never fork these rules: a
// record the classifier emits is exactly the
// record the generator flies and the sim declares,
// and a hostile record (levels/rows/cusp arithmetic
// wrong, tool not fitting a flat, steep-wall passes
// claimed) is no record everywhere — named, never
// guessed.
//
// Verify-first: terraced rectangular flats at
// distinct depths census as generic pockets cleared
// adaptive (morph spiral at an engagement pitch
// with an unrecorded tool) — clearing, not a
// measured finish: no flat area / Z level / finish
// stepover / cusp / wall-exclusion record is named
// and no config records a finishing stepover or
// ball-nose/endmill finishing tool. Spiralfinish
// is circular floors only, waterline steep walls,
// flowline trough boundaries, boundary-raster /
// constant-scallop 3D sculpted surfaces, rampentry
// a single-depth rect entry + rings; none measures
// terraced flats. This record is the measured
// horizontal finish: a part whose rectangular
// blind flats sit at >= 2 distinct Z levels
// (terraced) flies, per depth layer, a fine-
// stepover boustrophedon raster on the flats only
// — tool centre inset one tool radius from every
// wall, steep-wall passes 0 — at each stepdown
// level before profile. Cusp: ball-nose
// h = toolR - sqrt(toolR^2 - (stepover/2)^2), flat
// endmill 0; the clearing comparison is the same
// cusp at the 40%-dia clearing stepover generic
// adaptive clearing flies. Flats/levels measured
// from the solid; tool/stepover/stepdown from the
// recorded config/crib ball-nose or endmill only
// (never invented, no silent substitution). A
// bottom record (edge="bottom") flies only side-B
// in a ready flip, mirrored.

/** Tool/record match tolerance (mm). */
export const FLATLANDFINISH_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown flat and a
 * neighbour/profile edge (mm). */
export const FLATLANDFINISH_MIN_LAND_MM = 1.5;
/** Tool territory: flat min side / tool dia bounds
 * — wider than one tool (raster rows exist) but
 * not so wide the recorded tool is a rest tool. */
export const FLATLANDFINISH_MIN_WIDTH_RATIO = 3;
export const FLATLANDFINISH_MAX_WIDTH_RATIO = 20;
/** Clearing stepover generic adaptive clearing
 * flies, as a fraction of tool dia (engagement
 * pitch measured on the census fixture). */
export const FLATLANDFINISH_CLEARING_FRACTION = 0.4;

export interface FlatlandFinishRecord {
  /** "top" opens on the top face; "bottom" opens on
   * the bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Flat rects [x0,y0,x1,y1] flown by this layer
   * (all at depth_mm), side-A frame; a bottom
   * record mirrors with its layer. Same-depth flats
   * merge into one layer. */
  flats_mm: [number, number, number, number][];
  /** Measured flat depth from its opening (mm). */
  depth_mm: number;
  /** Distinct flat Z levels (depths) measured in
   * the part, ascending; >= 2 (terraced) and
   * includes depth_mm. */
  z_levels_mm: number[];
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
  /** Sum of flat areas flown by this layer (mm2). */
  flat_area_mm2: number;
  /** Raster rows per level across this layer's
   * flats at the recorded stepover. */
  raster_rows: number;
  /** Raster length per level across this layer's
   * flats (mm): rows + boustrophedon connectors. */
  raster_length_mm: number;
  /** level_count * raster_length_mm (mm). */
  total_length_mm: number;
  /** Clearing stepover comparison (mm): 40% dia. */
  clearing_stepover_mm: number;
  /** Raster rows per level at the clearing
   * stepover. */
  clearing_rows: number;
  /** Finishing cusp height (mm): ball-nose
   * toolR - sqrt(toolR^2-(stepover/2)^2), endmill 0. */
  scallop_mm: number;
  /** Cusp at the clearing stepover (mm). */
  clearing_scallop_mm: number;
  /** clearing_scallop_mm - scallop_mm. */
  cusp_reduction_mm: number;
  /** Tool-centre inset from every wall (mm):
   * tool dia/2 — steep walls excluded. */
  wall_exclusion_mm: number;
  /** Steep-wall passes flown: always 0. */
  steep_wall_passes: number;
  /** Sharp-corner residual area the round tool
   * cannot form, summed over flats (mm2):
   * 4 * (r^2 - pi r^2 / 4) per flat. */
  corner_residual_area_mm2: number;
  /** Nearest flat edge to nearest profile edge. */
  edge_land_mm: number;
}

export function flatlandfinishLevels(
  depthMm: number, stepdownMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / stepdownMm - 1e-9));
}

export function flatlandfinishScallopMm(
  toolKind: string, toolDiaMm: number, stepoverMm: number,
): number {
  if (toolKind !== "ball-nose") return 0;
  const r = toolDiaMm / 2;
  return r - Math.sqrt(Math.max(0, r * r - (stepoverMm / 2) ** 2));
}

/** Raster row Y positions for one flat: rows inset
 * one tool radius from the end walls, spacing
 * adjusted down to <= stepover so the last row
 * lands exactly on the far inset. */
export function flatlandfinishRowYsMm(
  flat: [number, number, number, number],
  toolDiaMm: number, stepoverMm: number,
): number[] {
  const r = toolDiaMm / 2;
  const y0 = flat[1] + r;
  const y1 = flat[3] - r;
  const span = Math.max(0, y1 - y0);
  const intervals = Math.max(1, Math.ceil(span / stepoverMm - 1e-9));
  const ys: number[] = [];
  for (let i = 0; i <= intervals; i++) {
    ys.push(y0 + (span * i) / intervals);
  }
  return ys;
}

export function flatlandfinishRasterRows(
  flats: [number, number, number, number][],
  toolDiaMm: number, stepoverMm: number,
): number {
  return flats.reduce(
    (s, f) => s + flatlandfinishRowYsMm(f, toolDiaMm, stepoverMm).length, 0);
}

/** Raster length per level: each row spans the
 * inset width, connectors join row ends
 * (boustrophedon), summing to the inset height. */
export function flatlandfinishRasterLengthMm(
  flats: [number, number, number, number][],
  toolDiaMm: number, stepoverMm: number,
): number {
  let s = 0;
  for (const f of flats) {
    const rows = flatlandfinishRowYsMm(f, toolDiaMm, stepoverMm).length;
    s += rows * Math.max(0, (f[2] - f[0]) - toolDiaMm) +
      Math.max(0, (f[3] - f[1]) - toolDiaMm);
  }
  return s;
}

export function flatlandfinishCornerResidualAreaMm2(
  flatCount: number, toolDiaMm: number,
): number {
  const r = toolDiaMm / 2;
  return flatCount * 4 * (r * r - (Math.PI * r * r) / 4);
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateFlatlandFinishRecord(
  value: unknown,
): { record: FlatlandFinishRecord } | { error: string } {
  const err = (m: string) => ({ error: `flatlandfinish record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (r.edge !== "top" && r.edge !== "bottom") {
    return err(`edge ${JSON.stringify(r.edge)} is not top/bottom`);
  }
  if (r.tool_kind !== "endmill" && r.tool_kind !== "ball-nose") {
    return err(
      `tool kind ${JSON.stringify(r.tool_kind)} is not endmill/ball-nose`);
  }
  if (!Array.isArray(r.flats_mm) || r.flats_mm.length === 0 ||
      !r.flats_mm.every((s) => Array.isArray(s) && s.length === 4 &&
        s.every(finite) && s[2] > s[0] && s[3] > s[1])) {
    return err("flats_mm is not a non-empty flat rect list");
  }
  if (!Array.isArray(r.z_levels_mm) || r.z_levels_mm.length < 2 ||
      !r.z_levels_mm.every(finite)) {
    return err(
      "z_levels_mm does not name >= 2 distinct flat Z levels " +
      "(terraced) — a single level is generic pocket territory");
  }
  const nums = [
    "depth_mm", "tool_dia_mm", "stepover_mm", "stepdown_mm",
    "actual_stepdown_mm", "flat_area_mm2", "raster_length_mm",
    "total_length_mm", "clearing_stepover_mm", "scallop_mm",
    "clearing_scallop_mm", "cusp_reduction_mm",
    "wall_exclusion_mm", "corner_residual_area_mm2",
    "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  for (const k of [
    "level_count", "raster_rows", "clearing_rows", "steep_wall_passes",
  ] as const) {
    if (!Number.isInteger(r[k]) || (r[k] as number) < 0) {
      return err(`${k} is not a non-negative integer`);
    }
  }
  const rec = r as unknown as FlatlandFinishRecord;
  const D = rec.tool_dia_mm;
  if (!(rec.depth_mm >= 1 && rec.depth_mm <= 60)) {
    return err(`flat depth ${rec.depth_mm} mm outside territory 1..60`);
  }
  if (!(D >= 2 && D <= 25)) return err(`tool dia ${D} mm outside territory 2..25`);
  const levels = [...rec.z_levels_mm].sort((a, b) => a - b);
  for (let i = 1; i < levels.length; i++) {
    if (levels[i]! - levels[i - 1]! <= 0.01) {
      return err(
        `z_levels_mm ${JSON.stringify(rec.z_levels_mm)} are not ` +
        `distinct terraced levels`);
    }
  }
  if (!levels.some((z) => Math.abs(z - rec.depth_mm) <= 0.01)) {
    return err(
      `depth ${rec.depth_mm} mm is not one of the measured ` +
      `z_levels_mm ${JSON.stringify(rec.z_levels_mm)}`);
  }
  for (const f of rec.flats_mm) {
    const w = f[2] - f[0];
    const h = f[3] - f[1];
    const minSide = Math.min(w, h);
    const maxSide = Math.max(w, h);
    if (!(minSide >= 8 && minSide <= 220 && maxSide <= 220)) {
      return err(
        `flat ${fmtRect(f)} mm outside territory min side 8..220, ` +
        `max side <= 220`);
    }
    if (maxSide / minSide > 3 + 0.01) {
      return err(
        `flat ${fmtRect(f)} aspect ${(maxSide / minSide).toFixed(2)} ` +
        `above flatlandfinish territory <= 3 (slot territory)`);
    }
    const ratio = minSide / D;
    if (!(ratio >= FLATLANDFINISH_MIN_WIDTH_RATIO - 0.01 &&
          ratio <= FLATLANDFINISH_MAX_WIDTH_RATIO + 0.01)) {
      return err(
        `flat min side/tool dia ${ratio.toFixed(2)} outside ` +
        `flatlandfinish territory ${FLATLANDFINISH_MIN_WIDTH_RATIO}..` +
        `${FLATLANDFINISH_MAX_WIDTH_RATIO} (tool too large leaves no ` +
        `raster room, too small is a rest tool)`);
    }
  }
  for (let i = 0; i < rec.flats_mm.length; i++) {
    for (let j = i + 1; j < rec.flats_mm.length; j++) {
      const a = rec.flats_mm[i]!;
      const b = rec.flats_mm[j]!;
      if (a[0] < b[2] - 0.01 && b[0] < a[2] - 0.01 &&
          a[1] < b[3] - 0.01 && b[1] < a[3] - 0.01) {
        return err(
          `flats ${fmtRect(a)} and ${fmtRect(b)} overlap — nested/` +
          `overlapping flats are ambiguous, never subset-flown`);
      }
    }
  }
  if (!(rec.stepover_mm >= D / 8 - 0.01 &&
        rec.stepover_mm <= D / 2 + 0.01)) {
    return err(`stepover ${rec.stepover_mm} mm outside dia/8..dia/2`);
  }
  if (!(rec.stepdown_mm >= D / 8 - 0.01 && rec.stepdown_mm <= D + 0.01)) {
    return err(`stepdown ${rec.stepdown_mm} mm outside dia/8..dia`);
  }
  const levelCount = flatlandfinishLevels(rec.depth_mm, rec.stepdown_mm);
  if (rec.level_count !== levelCount) {
    return err(
      `level count ${rec.level_count} != ceil(depth/stepdown) ${levelCount}`);
  }
  if (Math.abs(rec.actual_stepdown_mm -
        rec.depth_mm / rec.level_count) > 0.01) {
    return err(
      `actual stepdown ${rec.actual_stepdown_mm} != depth/levels ` +
      `${(rec.depth_mm / rec.level_count).toFixed(3)}`);
  }
  const area = rec.flats_mm.reduce(
    (s, f) => s + (f[2] - f[0]) * (f[3] - f[1]), 0);
  if (Math.abs(rec.flat_area_mm2 - area) > 0.5) {
    return err(
      `flat area ${rec.flat_area_mm2} mm2 != measured flats ` +
      `${area.toFixed(3)} mm2`);
  }
  const rows = flatlandfinishRasterRows(
    rec.flats_mm, D, rec.stepover_mm);
  if (rec.raster_rows !== rows) {
    return err(`raster rows ${rec.raster_rows} != measured rows ${rows}`);
  }
  const raster = flatlandfinishRasterLengthMm(
    rec.flats_mm, D, rec.stepover_mm);
  if (Math.abs(rec.raster_length_mm - raster) > 0.5) {
    return err(
      `raster length ${rec.raster_length_mm} mm != measured raster ` +
      `${raster.toFixed(3)} mm`);
  }
  const total = rec.level_count * rec.raster_length_mm;
  if (Math.abs(rec.total_length_mm - total) > 1) {
    return err(
      `total length ${rec.total_length_mm} != levels x raster ` +
      `${total.toFixed(3)}`);
  }
  const clearingStepover = FLATLANDFINISH_CLEARING_FRACTION * D;
  if (Math.abs(rec.clearing_stepover_mm - clearingStepover) > 0.01) {
    return err(
      `clearing stepover ${rec.clearing_stepover_mm} mm != 40% dia ` +
      `${clearingStepover.toFixed(3)} mm`);
  }
  const clearingRows = flatlandfinishRasterRows(
    rec.flats_mm, D, clearingStepover);
  if (rec.clearing_rows !== clearingRows) {
    return err(
      `clearing rows ${rec.clearing_rows} != measured rows ` +
      `${clearingRows} at clearing stepover`);
  }
  const scallop = flatlandfinishScallopMm(
    rec.tool_kind, D, rec.stepover_mm);
  if (Math.abs(rec.scallop_mm - scallop) > 0.001) {
    return err(
      `scallop ${rec.scallop_mm} mm != ${rec.tool_kind} cusp at ` +
      `stepover ${rec.stepover_mm} mm: ${scallop.toFixed(4)} mm`);
  }
  const clearingScallop = flatlandfinishScallopMm(
    rec.tool_kind, D, clearingStepover);
  if (Math.abs(rec.clearing_scallop_mm - clearingScallop) > 0.001) {
    return err(
      `clearing scallop ${rec.clearing_scallop_mm} mm != cusp at ` +
      `clearing stepover ${clearingStepover.toFixed(3)} mm: ` +
      `${clearingScallop.toFixed(4)} mm`);
  }
  if (Math.abs(rec.cusp_reduction_mm -
        (rec.clearing_scallop_mm - rec.scallop_mm)) > 0.001) {
    return err(
      `cusp reduction ${rec.cusp_reduction_mm} mm != clearing cusp ` +
      `- finish cusp ${(rec.clearing_scallop_mm - rec.scallop_mm).toFixed(4)} mm`);
  }
  if (Math.abs(rec.wall_exclusion_mm - D / 2) > 0.01) {
    return err(
      `wall exclusion ${rec.wall_exclusion_mm} mm != tool radius ` +
      `${(D / 2).toFixed(3)} mm (steep walls excluded)`);
  }
  if (rec.steep_wall_passes !== 0) {
    return err(
      `steep wall passes ${rec.steep_wall_passes} != 0 — flatland ` +
      `finishing flies flats only, walls excluded`);
  }
  const corner = flatlandfinishCornerResidualAreaMm2(
    rec.flats_mm.length, D);
  if (Math.abs(rec.corner_residual_area_mm2 - corner) > 0.05) {
    return err(
      `corner residual area ${rec.corner_residual_area_mm2} mm2 != ` +
      `measured ${corner.toFixed(3)} mm2`);
  }
  if (!(rec.edge_land_mm >= FLATLANDFINISH_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ` +
      `${FLATLANDFINISH_MIN_LAND_MM}`);
  }
  return { record: rec };
}

function fmtRect(f: [number, number, number, number]): string {
  return `(${f[0]},${f[1]})..(${f[2]},${f[3]})`;
}
