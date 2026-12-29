// Ramped pocket entry at a measured angle
// (v428rampentry) — one definition of the measured
// record and its validation, consumed by the
// classifier, the planner, the generator, the side-B
// synthesis, and the sim alike. Never fork these
// rules: a record the classifier emits is exactly
// the record the generator flies and the sim
// declares, and a hostile record (angle/entry/ring
// arithmetic wrong, tool not fitting the pocket
// width, entry run longer than the wall ring) is no
// record everywhere — named, never guessed.
//
// Verify-first: a blind pocket censuses as a generic
// pocket whose clearing entry is an unmeasured
// generic ramp (adaptive two-turn spiral, angle
// whatever the spiral takes) or, in the limit, a
// straight plunge at 90 deg — no entry angle, entry
// run length, or axial load proxy is named, and no
// config records an entry angle. Adaptive clearing
// controls area engagement, trochoidalslot flies
// slot loops, peckdrill is a hole cycle; none
// measures pocket entry. This record is the
// measured ramp entry for an axis-aligned
// rectangular blind pocket (aspect < 3, slot
// territory excluded): per level the tool ramps
// along the wall ring descending one actual
// stepdown over entry_length_mm =
// actual_stepdown / tan(angle_deg), flattens the
// ramp segment, then clears concentric rings at the
// recorded stepover before profile. Axial load
// proxy: angle_deg against the 90 deg plunge and
// axial_per_dia_mm = dia * tan(angle) of axial
// engagement per tool-diameter of entry travel.
// Pocket dims measured from the solid; tool/angle/
// stepdown/stepover from the recorded config/crib
// endmill only (never invented, no silent
// substitution). A bottom record (edge="bottom")
// flies only side-B in a ready flip, mirrored.

/** Tool/record match tolerance (mm). */
export const RAMPENTRY_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown pocket and a
 * neighbour/profile edge (mm). */
export const RAMPENTRY_MIN_LAND_MM = 1.5;
/** Pocket territory: length/width aspect below the
 * trochoidal slot floor. */
export const RAMPENTRY_MAX_ASPECT = 3;
/** Tool territory: pocket width / tool dia bounds —
 * wider than one tool (wall ring + rings exist) but
 * not so wide the recorded tool is a rest tool. */
export const RAMPENTRY_MIN_WIDTH_RATIO = 1.4;
export const RAMPENTRY_MAX_WIDTH_RATIO = 16;
/** Recorded ramp angle territory (deg). */
export const RAMPENTRY_MIN_ANGLE_DEG = 1;
export const RAMPENTRY_MAX_ANGLE_DEG = 6;

export interface RampEntryRecord {
  /** "top" opens on the top face; "bottom" opens on
   * the bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Pocket rectangles [x0,y0,x1,y1], side-A frame; a
   * bottom record mirrors with its layer. Same
   * width/depth/tool/angle merge into one layer. */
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
  /** Recorded ramp angle (deg), 1..6. */
  angle_deg: number;
  /** Entry run per level (mm):
   * actual_stepdown / tan(angle). */
  entry_length_mm: number;
  /** Smallest wall-ring perimeter over the pockets
   * (mm): 2*((length-dia)+(width-dia)) of the
   * binding pocket; the entry run must fit it. */
  ring_perimeter_mm: number;
  /** Recorded stepdown (mm), dia/8..dia. */
  stepdown_mm: number;
  /** ceil(depth / stepdown). */
  level_count: number;
  /** depth / level_count. */
  actual_stepdown_mm: number;
  /** Recorded clearing stepover (mm), dia/4..dia/2. */
  stepover_mm: number;
  /** Concentric clearing rings per pocket (wall ring
   * included), insets toolR + k*stepover while the
   * inset stays inside half the pocket width. */
  ring_count: number;
  /** pockets * levels. */
  entry_count: number;
  /** entry_length * entry_count (mm). */
  total_entry_length_mm: number;
  /** Axial engagement per tool-dia of entry travel
   * (mm): dia * tan(angle). */
  axial_per_dia_mm: number;
  /** Straight-plunge entry angle (deg). */
  plunge_angle_deg: number;
  /** plunge_angle - angle (deg). */
  angle_reduction_deg: number;
  /** Nearest pocket edge to nearest profile edge. */
  edge_land_mm: number;
}

/** Clearing ring insets for one pocket width: wall
 * ring at tool radius, then stepover inward while
 * the inset stays strictly inside half the width
 * (the innermost disc, stepover <= dia/2, still
 * covers the centre strip). */
export function rampentryRingInsets(
  widthMm: number, diaMm: number, stepoverMm: number,
): number[] {
  const insets: number[] = [];
  for (let inset = diaMm / 2;
       inset < widthMm / 2 - 1e-9;
       inset += stepoverMm) {
    insets.push(inset);
  }
  return insets;
}

export function rampentryLevels(
  depthMm: number, stepdownMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / stepdownMm - 1e-9));
}

/** Wall-ring perimeter for one pocket rect. */
export function rampentryRingPerimeter(
  lengthMm: number, widthMm: number, diaMm: number,
): number {
  return 2 * ((lengthMm - diaMm) + (widthMm - diaMm));
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateRampEntryRecord(
  value: unknown,
): { record: RampEntryRecord } | { error: string } {
  const err = (m: string) => ({ error: `rampentry record ${m}` });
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
    "tool_dia_mm", "angle_deg", "entry_length_mm",
    "ring_perimeter_mm", "stepdown_mm", "actual_stepdown_mm",
    "stepover_mm", "total_entry_length_mm", "axial_per_dia_mm",
    "plunge_angle_deg", "angle_reduction_deg", "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (!Number.isInteger(r.level_count) || (r.level_count as number) < 1) {
    return err("level_count is not a positive integer");
  }
  if (!Number.isInteger(r.ring_count) || (r.ring_count as number) < 1) {
    return err("ring_count is not a positive integer");
  }
  if (!Number.isInteger(r.entry_count) || (r.entry_count as number) < 1) {
    return err("entry_count is not a positive integer");
  }
  const rec = r as unknown as RampEntryRecord;
  const W = rec.pocket_width_mm;
  const D = rec.tool_dia_mm;
  if (!(W >= 8 && W <= 220)) return err(`pocket width ${W} mm outside territory 8..220`);
  if (!(rec.pocket_length_mm >= W && rec.pocket_length_mm <= 220)) {
    return err(`pocket length ${rec.pocket_length_mm} mm outside territory width..220`);
  }
  if (!(rec.pocket_depth_mm >= 1 && rec.pocket_depth_mm <= 60)) {
    return err(`pocket depth ${rec.pocket_depth_mm} mm outside territory 1..60`);
  }
  if (!(D >= 2 && D <= 25)) return err(`tool dia ${D} mm outside territory 2..25`);
  const ratio = W / D;
  if (!(ratio >= RAMPENTRY_MIN_WIDTH_RATIO - 0.01 &&
        ratio <= RAMPENTRY_MAX_WIDTH_RATIO + 0.01)) {
    return err(
      `pocket width/tool dia ${ratio.toFixed(2)} outside rampentry ` +
      `territory ${RAMPENTRY_MIN_WIDTH_RATIO}..` +
      `${RAMPENTRY_MAX_WIDTH_RATIO} (tool too large leaves no ring ` +
      `room, too small is a rest tool)`);
  }
  let maxLength = 0;
  let minRingPerim = Infinity;
  for (const s of rec.pockets_mm) {
    const dx = s[2] - s[0];
    const dy = s[3] - s[1];
    const w = Math.min(dx, dy);
    const len = Math.max(dx, dy);
    if (Math.abs(w - W) > 0.05) {
      return err(`pocket rect ${JSON.stringify(s)} width ${w.toFixed(2)} != pocket width ${W}`);
    }
    const aspect = len / w;
    if (!(aspect < RAMPENTRY_MAX_ASPECT + 0.01)) {
      return err(
        `pocket aspect ${aspect.toFixed(2)} at/above rampentry ` +
        `territory < ${RAMPENTRY_MAX_ASPECT} (slot territory)`);
    }
    maxLength = Math.max(maxLength, len);
    minRingPerim = Math.min(
      minRingPerim, rampentryRingPerimeter(len, w, D));
  }
  if (Math.abs(rec.pocket_length_mm - maxLength) > 0.05) {
    return err(`pocket length ${rec.pocket_length_mm} != longest pocket ${maxLength.toFixed(2)}`);
  }
  if (Math.abs(rec.ring_perimeter_mm - minRingPerim) > 0.05) {
    return err(
      `ring perimeter ${rec.ring_perimeter_mm} != smallest wall ring ` +
      `${minRingPerim.toFixed(3)}`);
  }
  if (!(rec.angle_deg >= RAMPENTRY_MIN_ANGLE_DEG - 0.01 &&
        rec.angle_deg <= RAMPENTRY_MAX_ANGLE_DEG + 0.01)) {
    return err(
      `ramp angle ${rec.angle_deg} deg outside territory ` +
      `${RAMPENTRY_MIN_ANGLE_DEG}..${RAMPENTRY_MAX_ANGLE_DEG}`);
  }
  if (!(rec.stepdown_mm >= D / 8 - 0.01 && rec.stepdown_mm <= D + 0.01)) {
    return err(`stepdown ${rec.stepdown_mm} mm outside dia/8..dia`);
  }
  const levels = rampentryLevels(rec.pocket_depth_mm, rec.stepdown_mm);
  if (rec.level_count !== levels) {
    return err(`level count ${rec.level_count} != ceil(depth/stepdown) ${levels}`);
  }
  if (Math.abs(rec.actual_stepdown_mm -
        rec.pocket_depth_mm / rec.level_count) > 0.01) {
    return err(
      `actual stepdown ${rec.actual_stepdown_mm} != depth/levels ` +
      `${(rec.pocket_depth_mm / rec.level_count).toFixed(3)}`);
  }
  const tan = Math.tan((rec.angle_deg * Math.PI) / 180);
  const entry = rec.actual_stepdown_mm / tan;
  if (Math.abs(rec.entry_length_mm - entry) > 0.05) {
    return err(
      `entry length ${rec.entry_length_mm} mm != actual stepdown / ` +
      `tan(angle) ${entry.toFixed(3)} mm`);
  }
  if (!(rec.entry_length_mm <= rec.ring_perimeter_mm + 0.05)) {
    return err(
      `entry length ${rec.entry_length_mm} mm exceeds wall ring ` +
      `perimeter ${rec.ring_perimeter_mm} mm — pocket too small ` +
      `for the recorded angle`);
  }
  if (!(rec.stepover_mm >= D / 4 - 0.01 &&
        rec.stepover_mm <= D / 2 + 0.01)) {
    return err(`stepover ${rec.stepover_mm} mm outside dia/4..dia/2`);
  }
  const rings = rampentryRingInsets(W, D, rec.stepover_mm).length;
  if (rec.ring_count !== rings) {
    return err(`ring count ${rec.ring_count} != measured rings ${rings}`);
  }
  const entries = rec.pockets_mm.length * rec.level_count;
  if (rec.entry_count !== entries) {
    return err(`entry count ${rec.entry_count} != pockets x levels ${entries}`);
  }
  if (Math.abs(rec.total_entry_length_mm -
        rec.entry_length_mm * rec.entry_count) > 0.1) {
    return err(
      `total entry length ${rec.total_entry_length_mm} != entry x ` +
      `count ${(rec.entry_length_mm * rec.entry_count).toFixed(3)}`);
  }
  if (Math.abs(rec.axial_per_dia_mm - D * tan) > 0.01) {
    return err(
      `axial per dia ${rec.axial_per_dia_mm} mm != dia x tan(angle) ` +
      `${(D * tan).toFixed(3)} mm`);
  }
  if (Math.abs(rec.plunge_angle_deg - 90) > 0.01) {
    return err(`plunge angle ${rec.plunge_angle_deg} deg != 90`);
  }
  if (Math.abs(rec.angle_reduction_deg -
        (90 - rec.angle_deg)) > 0.01) {
    return err(
      `angle reduction ${rec.angle_reduction_deg} != 90 - angle ` +
      `${(90 - rec.angle_deg).toFixed(3)}`);
  }
  if (!(rec.edge_land_mm >= RAMPENTRY_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${RAMPENTRY_MIN_LAND_MM}`);
  }
  return { record: rec };
}
