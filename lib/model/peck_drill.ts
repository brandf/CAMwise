// Measured peck drilling cycle (v428peckdrill) — one
// definition of the measured record and its validation,
// consumed by the classifier, the planner, the
// generator, the side-B synthesis, and the sim alike.
// Never fork these rules: a record the classifier emits
// is exactly the record the generator flies and the sim
// declares, and a hostile record (ratio/increment/count
// arithmetic wrong, tool dia not the hole dia, retract
// out of territory) is no record everywhere — named,
// never guessed.
//
// Verify-first: generic drill already pecks at a fixed
// one tool diameter with full retract, but unmeasured
// and unrecorded (no config peck depth, no ratio
// census, a plan may bore instead). This record is the
// measured cycle for a deep hole (depth/diameter ratio
// >= 3): dia/depth/ratio measured from the solid,
// increment/count/retract measured from the recorded
// config/crib drill (tool data never invented, an
// endmill bore is never silently substituted). A bottom
// record (edge="bottom") flies only side-B in a ready
// flip, mirrored through the flip datum.

/** Tool/record match tolerance (mm). */
export const PECKDRILL_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown deep hole disc and a
 * neighbour/profile edge (mm). */
export const PECKDRILL_MIN_LAND_MM = 1.5;
/** Deep-hole territory: depth/diameter ratio bounds. */
export const PECKDRILL_MIN_RATIO = 3;
export const PECKDRILL_MAX_RATIO = 12;

export interface PeckDrillRecord {
  /** "top" opens on the top face (or a pocket floor
   * start_depth below it); "bottom" opens on the bottom
   * face and flies only side-B. */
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
  /** hole_depth_mm / hole_dia_mm. */
  depth_ratio: number;
  /** Recorded peck increment (mm), dia/4..dia. */
  peck_increment_mm: number;
  /** ceil(hole_depth / increment). */
  peck_count: number;
  /** Retract height above the opening between pecks
   * (mm), clearing chips clear of the hole mouth. */
  retract_mm: number;
  /** Recorded drill diameter (mm) == hole dia. */
  tool_dia_mm: number;
  /** True when the hole passes through the part. */
  through: boolean;
  /** Nearest hole-disc edge to nearest profile edge. */
  edge_land_mm: number;
}

export function peckdrillCount(depthMm: number, incrementMm: number): number {
  return Math.max(1, Math.ceil(depthMm / incrementMm - 1e-9));
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validatePeckDrillRecord(
  value: unknown,
): { record: PeckDrillRecord } | { error: string } {
  const err = (m: string) => ({ error: `peckdrill record ${m}` });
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
    "hole_dia_mm", "hole_depth_mm", "start_depth_mm", "depth_ratio",
    "peck_increment_mm", "retract_mm", "tool_dia_mm", "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (!Number.isInteger(r.peck_count) || (r.peck_count as number) < 1) {
    return err("peck_count is not a positive integer");
  }
  if (typeof r.through !== "boolean") return err("through is not boolean");
  const rec = r as unknown as PeckDrillRecord;
  if (!(rec.hole_dia_mm >= 2 && rec.hole_dia_mm <= 10)) {
    return err(`hole dia ${rec.hole_dia_mm} mm outside territory 2..10`);
  }
  if (!(rec.hole_depth_mm > 0 && rec.hole_depth_mm <= 200)) {
    return err(`hole depth ${rec.hole_depth_mm} mm outside territory`);
  }
  if (!(rec.start_depth_mm >= 0 && rec.start_depth_mm <= 200)) {
    return err(`start depth ${rec.start_depth_mm} mm outside territory`);
  }
  const ratio = rec.hole_depth_mm / rec.hole_dia_mm;
  if (Math.abs(rec.depth_ratio - ratio) > 0.01) {
    return err(
      `depth ratio ${rec.depth_ratio} != depth/dia ${ratio.toFixed(3)}`);
  }
  if (!(ratio >= PECKDRILL_MIN_RATIO - 0.01 &&
        ratio <= PECKDRILL_MAX_RATIO + 0.01)) {
    return err(
      `depth ratio ${ratio.toFixed(2)} outside deep territory ` +
      `${PECKDRILL_MIN_RATIO}..${PECKDRILL_MAX_RATIO}`);
  }
  if (!(rec.peck_increment_mm >= rec.hole_dia_mm / 4 - 0.01 &&
        rec.peck_increment_mm <= rec.hole_dia_mm + 0.01)) {
    return err(
      `peck increment ${rec.peck_increment_mm} mm outside ` +
      `dia/4..dia (${(rec.hole_dia_mm / 4).toFixed(2)}..${rec.hole_dia_mm})`);
  }
  const count = peckdrillCount(rec.hole_depth_mm, rec.peck_increment_mm);
  if (rec.peck_count !== count) {
    return err(
      `peck count ${rec.peck_count} != ceil(depth/increment) ${count}`);
  }
  if (!(rec.retract_mm >= 0.5 && rec.retract_mm <= 10)) {
    return err(`retract ${rec.retract_mm} mm outside 0.5..10`);
  }
  if (Math.abs(rec.tool_dia_mm - rec.hole_dia_mm) > PECKDRILL_MATCH_TOL_MM) {
    return err(
      `tool dia ${rec.tool_dia_mm} mm != hole dia ${rec.hole_dia_mm} mm ` +
      `(recorded drill only, never substituted)`);
  }
  if (!(rec.edge_land_mm >= PECKDRILL_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${PECKDRILL_MIN_LAND_MM}`);
  }
  if (rec.edge === "bottom" && rec.through) {
    return err("bottom through hole is top work, not side-B");
  }
  return { record: rec };
}
