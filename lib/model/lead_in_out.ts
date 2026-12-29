// Profile lead-in/lead-out tangent arcs with measured
// overlap (v428leadinout) — one definition of the
// measured record and its validation, consumed by the
// classifier, the planner, the generator, the layout
// translation, and the sim alike. Never fork these
// rules: a record the classifier emits is exactly the
// record the generator flies and the sim checks, and a
// hostile record (arc/overlap/waste arithmetic wrong,
// start not on a straight edge, tool outside
// territory) is no record everywhere — named, never
// guessed.
//
// Verify-first: the generic profile already ramps in
// radially from outside to a corner-arc start at
// first-level depth, later levels plunge at the start
// and helical-descend along the contour, with no
// lead-out and no overlap — the wall is entered
// on-wall at the start point every level (witness /
// dwell nick), tangent deviation unmeasured. This
// record is the measured tangent strategy: start at
// the midpoint of the longest straight profile edge,
// lead in on a tangent arc of lead_radius_mm sweeping
// lead_angle_deg through the waste (descending along
// the arc, at level depth before the tool edge first
// touches the wall), fly the closed contour, overlap
// overlap_mm past the start, and lead out on the
// mirror tangent arc. Perimeter/start/edge measured
// from the solid; tool/radius/angle/overlap from the
// recorded config/crib endmill only (never invented,
// no silent substitution). The profile defers to
// side B last in a ready flip and the arcs mirror
// with it; no flip, it flies side A.

/** Tool/record match tolerance (mm). */
export const LEADINOUT_MATCH_TOL_MM = 0.05;
/** Minimum land from the lead arc projection to the
 * start-edge corners beyond tool/overlap reach (mm). */
export const LEADINOUT_MIN_LAND_MM = 1.5;
/** Straight start-edge territory (mm). */
export const LEADINOUT_MIN_EDGE_MM = 40;

export interface LeadInOutRecord {
  /** Wall start point: midpoint of the longest
   * straight profile edge, sheet frame. */
  start_mm: [number, number];
  /** Unit tangent along the start edge (undirected;
   * travel direction follows the contour). */
  tangent_mm: [number, number];
  /** Unit outward normal of the start edge (waste
   * side). */
  outward_mm: [number, number];
  /** Generic radial-ramp outward unit at the generic
   * anchor, for the tangent-deviation measurement. */
  generic_outward_mm: [number, number];
  /** Profile outline bbox [x0,y0,x1,y1], sheet frame. */
  bbox_mm: [number, number, number, number];
  /** Measured closed profile perimeter (mm). */
  perimeter_mm: number;
  /** Measured longest straight edge length (mm). */
  edge_length_mm: number;
  /** Measured profile cut depth (part thickness, mm). */
  depth_mm: number;
  /** Recorded profile endmill diameter (mm). */
  tool_dia_mm: number;
  /** Tangent lead arc radius (mm), dia/2..2*dia. */
  lead_radius_mm: number;
  /** Tangent lead arc sweep (deg), 45..120. */
  lead_angle_deg: number;
  /** Contour overlap past the start (mm), dia/4..dia. */
  overlap_mm: number;
  /** lead_radius * angle in radians (mm). */
  arc_length_mm: number;
  /** Farthest tool-envelope reach into the waste from
   * the wall: dia + R*(1-cos(angle)) (mm). */
  waste_reach_mm: number;
  /** Travel at level depth in the waste before the
   * tool edge first touches the wall = arc length
   * (generic radial ramp: 0, it lands on the wall). */
  full_depth_before_wall_mm: number;
  /** Tangent-arc entry deviation from the wall
   * tangent (deg): 0 by construction. */
  tangent_deviation_deg: number;
  /** Generic radial ramp deviation from the wall
   * tangent (deg, folded 0..90) at the generic
   * anchor — the witness-entry angle measured. */
  generic_tangent_deviation_deg: number;
  /** Start-edge half length minus the lead projection
   * reach (R*sin(angle) + overlap + tool radius):
   * surviving land to the nearer corner (mm). */
  corner_land_mm: number;
}

/** Lead projection reach along the start edge from
 * the start point: arc tangent projection plus
 * overlap plus tool radius. */
export function leadinoutProjectionMm(
  radiusMm: number, angleDeg: number, overlapMm: number, diaMm: number,
): number {
  return radiusMm * Math.sin(angleDeg * Math.PI / 180) +
    overlapMm + diaMm / 2;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);
const pair = (v: unknown): v is [number, number] =>
  Array.isArray(v) && v.length === 2 && v.every(finite);

export function validateLeadInOutRecord(
  value: unknown,
): { record: LeadInOutRecord } | { error: string } {
  const err = (m: string) => ({ error: `leadinout record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  for (const k of ["start_mm", "tangent_mm", "outward_mm",
    "generic_outward_mm"] as const) {
    if (!pair(r[k])) return err(`${k} is not a finite pair`);
  }
  if (!Array.isArray(r.bbox_mm) || r.bbox_mm.length !== 4 ||
      !r.bbox_mm.every(finite) ||
      !(r.bbox_mm[2] > r.bbox_mm[0] && r.bbox_mm[3] > r.bbox_mm[1])) {
    return err("bbox_mm is not a finite profile bbox");
  }
  const nums = [
    "perimeter_mm", "edge_length_mm", "depth_mm", "tool_dia_mm",
    "lead_radius_mm", "lead_angle_deg", "overlap_mm", "arc_length_mm",
    "waste_reach_mm", "full_depth_before_wall_mm",
    "tangent_deviation_deg", "generic_tangent_deviation_deg",
    "corner_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  const rec = r as unknown as LeadInOutRecord;
  const D = rec.tool_dia_mm;
  const R = rec.lead_radius_mm;
  const A = rec.lead_angle_deg;
  if (!(rec.perimeter_mm >= 80 && rec.perimeter_mm <= 4000)) {
    return err(`perimeter ${rec.perimeter_mm} mm outside territory 80..4000`);
  }
  if (!(rec.edge_length_mm >= LEADINOUT_MIN_EDGE_MM &&
        rec.edge_length_mm <= rec.perimeter_mm / 2 + 0.05)) {
    return err(
      `start edge ${rec.edge_length_mm} mm outside territory ` +
      `${LEADINOUT_MIN_EDGE_MM}..perimeter/2 (no straight start edge)`);
  }
  if (!(rec.depth_mm >= 1 && rec.depth_mm <= 60)) {
    return err(`profile depth ${rec.depth_mm} mm outside territory 1..60`);
  }
  if (!(D >= 2 && D <= 25)) {
    return err(`tool dia ${D} mm outside territory 2..25`);
  }
  if (!(R >= D / 2 - 0.01 && R <= 2 * D + 0.01)) {
    return err(
      `lead radius ${R} mm outside dia/2..2*dia ` +
      `(${(D / 2).toFixed(2)}..${(2 * D).toFixed(2)})`);
  }
  if (!(A >= 45 && A <= 120)) {
    return err(`lead angle ${A} deg outside territory 45..120`);
  }
  if (!(rec.overlap_mm >= D / 4 - 0.01 && rec.overlap_mm <= D + 0.01)) {
    return err(
      `overlap ${rec.overlap_mm} mm outside dia/4..dia ` +
      `(${(D / 4).toFixed(2)}..${D.toFixed(2)})`);
  }
  const [sx, sy] = rec.start_mm;
  const bb = rec.bbox_mm;
  if (sx < bb[0] - 0.05 || sx > bb[2] + 0.05 ||
      sy < bb[1] - 0.05 || sy > bb[3] + 0.05) {
    return err(
      `start (${sx},${sy}) outside profile bbox (${bb.join(",")})`);
  }
  const unit = (p: [number, number]) => Math.hypot(p[0], p[1]);
  for (const [k, p] of [["tangent_mm", rec.tangent_mm],
    ["outward_mm", rec.outward_mm],
    ["generic_outward_mm", rec.generic_outward_mm]] as const) {
    if (Math.abs(unit(p) - 1) > 0.01) {
      return err(`${k} is not a unit vector (|v| ${unit(p).toFixed(3)})`);
    }
  }
  const dotTO = rec.tangent_mm[0] * rec.outward_mm[0] +
    rec.tangent_mm[1] * rec.outward_mm[1];
  if (Math.abs(dotTO) > 0.01) {
    return err(
      `tangent/outward not perpendicular (dot ${dotTO.toFixed(3)})`);
  }
  const arc = R * A * Math.PI / 180;
  if (Math.abs(rec.arc_length_mm - arc) > 0.01) {
    return err(
      `arc length ${rec.arc_length_mm} != radius*angle ${arc.toFixed(3)}`);
  }
  const reach = D + R * (1 - Math.cos(A * Math.PI / 180));
  if (Math.abs(rec.waste_reach_mm - reach) > 0.01) {
    return err(
      `waste reach ${rec.waste_reach_mm} != dia+R*(1-cos angle) ` +
      `${reach.toFixed(3)}`);
  }
  if (Math.abs(rec.full_depth_before_wall_mm - rec.arc_length_mm) > 0.01) {
    return err(
      `full-depth-before-wall ${rec.full_depth_before_wall_mm} != ` +
      `arc length ${rec.arc_length_mm}`);
  }
  if (Math.abs(rec.tangent_deviation_deg) > 0.01) {
    return err(
      `tangent deviation ${rec.tangent_deviation_deg} deg != 0 ` +
      `(tangent arc by construction)`);
  }
  const dotGT = Math.abs(
    rec.generic_outward_mm[0] * rec.tangent_mm[0] +
    rec.generic_outward_mm[1] * rec.tangent_mm[1]);
  const genericDev = Math.acos(Math.min(1, dotGT)) * 180 / Math.PI;
  if (Math.abs(rec.generic_tangent_deviation_deg - genericDev) > 0.5) {
    return err(
      `generic tangent deviation ${rec.generic_tangent_deviation_deg} ` +
      `deg != measured radial-ramp deviation ${genericDev.toFixed(2)}`);
  }
  const land = rec.edge_length_mm / 2 -
    leadinoutProjectionMm(R, A, rec.overlap_mm, D);
  if (Math.abs(rec.corner_land_mm - land) > 0.01) {
    return err(
      `corner land ${rec.corner_land_mm} != edge/2-projection ` +
      `${land.toFixed(3)}`);
  }
  if (rec.corner_land_mm < LEADINOUT_MIN_LAND_MM - 0.01) {
    return err(
      `corner land ${rec.corner_land_mm} mm below ` +
      `${LEADINOUT_MIN_LAND_MM} (lead arc reaches the corner; ` +
      `tool too large / no waste side)`);
  }
  return { record: rec };
}
