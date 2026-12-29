// Spot/center drill before drilling (v428spotdrill) —
// one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (spot wider than the hole, cone arithmetic wrong,
// tool too small to reach the spot dia, angle out of
// territory) is no record everywhere — named, never
// guessed.
//
// Verify-first: no spot/center drill existed — holes
// drilled directly, entry location unprepared. This
// record is the measured preparation cone flown BEFORE
// its drill: hole centre/dia/depth measured from the
// solid, spot dia/depth/angle from the recorded
// config/crib spot/center drill (tool data never
// invented, an endmill/V-bit is never substituted).
// Spot dia <= hole dia, so the cone volume is a subset
// of the hole cylinder — the finished wall/floor is
// preserved, and a spot wider than the hole (a
// countersink the model does not have) refuses. A
// bottom record (edge="bottom") flies only side-B in
// a ready flip, mirrored through the flip datum.

/** Tool/record match tolerance (mm). */
export const SPOTDRILL_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown hole disc and a
 * neighbour/profile edge (mm). */
export const SPOTDRILL_MIN_LAND_MM = 1.5;
/** Hole territory: diameter bounds (mm). Wider holes
 * are bore territory — a silent control. */
export const SPOTDRILL_MIN_HOLE_DIA_MM = 2;
export const SPOTDRILL_MAX_HOLE_DIA_MM = 12;
/** Spot/hole diameter relation bounds: the spot must
 * locate the drill (ratio floor) and never widen the
 * modeled hole (ratio ceiling 1). */
export const SPOTDRILL_MIN_RATIO = 0.4;
export const SPOTDRILL_MAX_RATIO = 1;
/** Recorded spot/center-drill included angle bounds. */
export const SPOTDRILL_MIN_ANGLE_DEG = 60;
export const SPOTDRILL_MAX_ANGLE_DEG = 140;

export interface SpotDrillRecord {
  /** "top" opens on the top face (or a pocket floor
   * start_depth below it); "bottom" opens on the
   * bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Hole centres, side-A frame; a bottom record
   * mirrors with its layer. */
  centres_mm: [number, number][];
  /** Measured hole diameter (mm). */
  hole_dia_mm: number;
  /** Measured hole depth from its opening (mm). */
  hole_depth_mm: number;
  /** Opening offset below the opening face (pocket
   * floor depth; 0 from the face itself). */
  start_depth_mm: number;
  /** Spot diameter at the opening plane (mm). */
  spot_dia_mm: number;
  /** Spot cone tip depth below the opening (mm):
   * (spot_dia/2) / tan(angle/2). */
  spot_depth_mm: number;
  /** spot_dia_mm / hole_dia_mm. */
  spot_ratio: number;
  /** Recorded spot/center-drill included angle (deg). */
  angle_deg: number;
  /** Recorded spot/center-drill diameter (mm); must
   * reach the spot dia. */
  tool_dia_mm: number;
  /** True when the hole passes through the part. */
  through: boolean;
  /** Nearest hole-disc edge to nearest profile edge. */
  edge_land_mm: number;
}

export function spotdrillDepthMm(
  spotDiaMm: number, angleDeg: number,
): number {
  return (spotDiaMm / 2) /
    Math.tan((angleDeg / 2) * (Math.PI / 180));
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateSpotDrillRecord(
  value: unknown,
): { record: SpotDrillRecord } | { error: string } {
  const err = (m: string) => ({ error: `spotdrill record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (r.edge !== "top" && r.edge !== "bottom") {
    return err(`edge ${JSON.stringify(r.edge)} is not top/bottom`);
  }
  if (!Array.isArray(r.centres_mm) || r.centres_mm.length === 0 ||
      !r.centres_mm.every((c) => Array.isArray(c) && c.length === 2 &&
        finite(c[0]) && finite(c[1]))) {
    return err("centres_mm is not a non-empty centre list");
  }
  const nums = [
    "hole_dia_mm", "hole_depth_mm", "start_depth_mm", "spot_dia_mm",
    "spot_depth_mm", "spot_ratio", "angle_deg", "tool_dia_mm",
    "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (typeof r.through !== "boolean") return err("through is not boolean");
  const rec = r as unknown as SpotDrillRecord;
  if (!(rec.hole_dia_mm >= SPOTDRILL_MIN_HOLE_DIA_MM &&
        rec.hole_dia_mm <= SPOTDRILL_MAX_HOLE_DIA_MM)) {
    return err(
      `hole dia ${rec.hole_dia_mm} mm outside territory ` +
      `${SPOTDRILL_MIN_HOLE_DIA_MM}..${SPOTDRILL_MAX_HOLE_DIA_MM}`);
  }
  if (!(rec.hole_depth_mm > 0 && rec.hole_depth_mm <= 200)) {
    return err(`hole depth ${rec.hole_depth_mm} mm outside territory`);
  }
  if (!(rec.start_depth_mm >= 0 && rec.start_depth_mm <= 200)) {
    return err(`start depth ${rec.start_depth_mm} mm outside territory`);
  }
  if (!(rec.angle_deg >= SPOTDRILL_MIN_ANGLE_DEG &&
        rec.angle_deg <= SPOTDRILL_MAX_ANGLE_DEG)) {
    return err(
      `angle ${rec.angle_deg} deg outside territory ` +
      `${SPOTDRILL_MIN_ANGLE_DEG}..${SPOTDRILL_MAX_ANGLE_DEG}`);
  }
  const ratio = rec.spot_dia_mm / rec.hole_dia_mm;
  if (Math.abs(rec.spot_ratio - ratio) > 0.01) {
    return err(
      `spot ratio ${rec.spot_ratio} != spot/hole ${ratio.toFixed(3)}`);
  }
  if (!(ratio >= SPOTDRILL_MIN_RATIO - 0.01 &&
        ratio <= SPOTDRILL_MAX_RATIO + 0.01)) {
    return err(
      `spot/hole diameter relation ${ratio.toFixed(2)} outside ` +
      `${SPOTDRILL_MIN_RATIO}..${SPOTDRILL_MAX_RATIO} (a spot wider ` +
      `than the hole cuts a countersink the model does not have)`);
  }
  const depth = spotdrillDepthMm(rec.spot_dia_mm, rec.angle_deg);
  if (Math.abs(rec.spot_depth_mm - depth) > 0.05) {
    return err(
      `spot depth ${rec.spot_depth_mm} mm != cone depth ` +
      `${depth.toFixed(3)} mm for spot dia ${rec.spot_dia_mm} mm ` +
      `at angle ${rec.angle_deg} deg`);
  }
  if (!(rec.spot_depth_mm <= rec.hole_depth_mm - 1 + 0.01)) {
    return err(
      `spot depth ${rec.spot_depth_mm} mm leaves less than 1 mm ` +
      `of hole depth ${rec.hole_depth_mm} mm below the cone tip ` +
      `(shallow hole, spot would reach the floor)`);
  }
  if (rec.tool_dia_mm < rec.spot_dia_mm - SPOTDRILL_MATCH_TOL_MM) {
    return err(
      `tool dia ${rec.tool_dia_mm} mm cannot reach spot dia ` +
      `${rec.spot_dia_mm} mm (recorded spot drill only, ` +
      `never substituted)`);
  }
  if (!(rec.edge_land_mm >= SPOTDRILL_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${SPOTDRILL_MIN_LAND_MM}`);
  }
  if (rec.edge === "bottom" && rec.through) {
    return err("bottom through hole is top work, not side-B");
  }
  return { record: rec };
}
