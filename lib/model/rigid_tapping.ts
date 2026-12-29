// Rigid tapping cycle for modeled threads
// (v428rigidtapping) — one definition of the measured
// record and its validation, consumed by the
// classifier, the planner, the generator, the side-B
// synthesis, and the sim alike. Never fork these
// rules: a record the classifier emits is exactly the
// record the generator flies and the sim declares, and
// a hostile record (tap dia/pitch not the named
// thread, feed not pitch x spindle, reversal past a
// blind floor, reach short) is no record everywhere —
// named, never guessed.
//
// Verify-first: no rigid tapping existed — a modeled
// tap-drill hole was thread-milled (helical
// interpolation, v428threadmilling) or left as a plain
// drilled hole for a hand tap. This record is the
// measured synchronized cycle: tap-drill at the minor
// dia, then a recorded tap of exactly the major dia
// and named pitch feeds at feed = pitch x spindle
// (mm/min) to a measured reversal depth (full-thread
// depth + one pitch of chamfer runout; blind reversal
// stays above the floor, thru reversal lands at the
// far face, never below the stock bottom) and
// reverses out on the
// same axis. Tool data never invented: the tap is
// recorded config tap_* or a crib tap
// TAP<dia>P<pitch> with recorded reach, and the
// spindle is recorded config spindle_rpm or the crib
// tap's recorded feeds.spindle_rpm — an
// endmill/thread-mill/drill is never substituted.
// Distinct from thread milling (helical interpolation
// with a smaller mill — never double-flown, tapping
// does not replace it where that opt-in flies),
// reamerfinish (undersize drill + reamer), spotdrill
// (entry cone before the tap drill — composes),
// peckdrill (deep-hole drill cycle — the tap follows
// its drill), countersink/counterbore (modeled
// finished openings — silent controls). A bottom
// record (edge="bottom") flies only side-B in a ready
// flip, mirrored through the flip datum; the tap axis
// is vertical so the mirror cannot change handedness
// (a right-hand tap stays right-hand).
import { parseThreadSpec } from "./thread_milling.ts";

/** Tool/record match tolerance (mm). */
export const RIGIDTAPPING_MATCH_TOL_MM = 0.05;
/** Minimum land between the major disc and a
 * neighbour hole / profile edge (mm). */
export const RIGIDTAPPING_MIN_LAND_MM = 1.0;
/** Thread territory: major diameter bounds (mm).
 * Wider threads are thread-milling territory. */
export const RIGIDTAPPING_MIN_MAJOR_MM = 3;
export const RIGIDTAPPING_MAX_MAJOR_MM = 16;
/** Pitch territory (mm). */
export const RIGIDTAPPING_MIN_PITCH_MM = 0.35;
export const RIGIDTAPPING_MAX_PITCH_MM = 2.5;
/** Recorded spindle band (rpm): below the floor the
 * feed sync is not a rigid cycle, above the ceiling
 * no tap of this territory runs. */
export const RIGIDTAPPING_MIN_RPM = 50;
export const RIGIDTAPPING_MAX_RPM = 4000;
/** Hole depth / major ratio ceiling. */
export const RIGIDTAPPING_MAX_DEPTH_RATIO = 6;

export interface RigidTappingRecord {
  /** "top" opens on the top face; "bottom" opens on
   * the bottom face and flies only side-B. Pocket-
   * floor openings are refused by name (pocket-wall
   * clearance for the major disc is unmeasured), so
   * start_depth_mm is always 0. */
  edge: "top" | "bottom";
  /** Hole centres, side-A frame; a bottom record
   * mirrors with its layer. */
  centres_mm: [number, number][];
  /** Canonical "M<major>x<pitch>" as named. */
  thread: string;
  major_dia_mm: number;
  pitch_mm: number;
  /** Tap-drill (nominal minor) diameter: major-pitch. */
  minor_dia_mm: number;
  /** Measured drilled hole diameter. */
  hole_dia_mm: number;
  /** Measured hole depth from its opening (mm). */
  hole_depth_mm: number;
  start_depth_mm: number;
  /** Full-thread depth from the opening (mm). */
  thread_depth_mm: number;
  /** Measured reversal depth: tap tip depth where the
   * spindle reverses — thread_depth + one pitch. */
  reversal_depth_mm: number;
  /** Synchronized turns to full-thread depth:
   * thread_depth / pitch. */
  turns: number;
  /** Recorded tap diameter (mm); must equal major. */
  tap_dia_mm: number;
  /** Recorded tap pitch (mm); must equal pitch. */
  tap_pitch_mm: number;
  /** Recorded tap reach, tip to holder face (mm). */
  tap_reach_mm: number;
  /** Recorded spindle speed (rpm). */
  spindle_rpm: number;
  /** Synchronized feed: pitch x spindle (mm/min). */
  feed_mm_min: number;
  /** Synchronized feed in generator units (mm/s). */
  feed_mm_s: number;
  /** True when the hole passes through the part. */
  through: boolean;
  /** Nearest major-disc edge to nearest profile edge. */
  edge_land_mm: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateRigidTappingRecord(
  value: unknown,
): { record: RigidTappingRecord } | { error: string } {
  const err = (m: string) => ({ error: `rigidtapping record ${m}` });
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
  const spec = parseThreadSpec(r.thread);
  if (!spec) {
    return err(
      `thread spec ${JSON.stringify(r.thread)} is not a metric ` +
      `M<major>x<pitch> spec`);
  }
  const nums = [
    "major_dia_mm", "pitch_mm", "minor_dia_mm", "hole_dia_mm",
    "hole_depth_mm", "start_depth_mm", "thread_depth_mm",
    "reversal_depth_mm", "turns", "tap_dia_mm", "tap_pitch_mm",
    "tap_reach_mm", "spindle_rpm", "feed_mm_min", "feed_mm_s",
    "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (typeof r.through !== "boolean") return err("through is not boolean");
  const rec = r as unknown as RigidTappingRecord;
  if (Math.abs(rec.major_dia_mm - spec.major_dia_mm) > 0.01 ||
      Math.abs(rec.pitch_mm - spec.pitch_mm) > 0.01 ||
      Math.abs(rec.minor_dia_mm - spec.minor_dia_mm) > 0.01) {
    return err(
      `major/pitch/minor D${rec.major_dia_mm}x${rec.pitch_mm}/` +
      `D${rec.minor_dia_mm} do not match the ${spec.thread} spec`);
  }
  if (!(rec.major_dia_mm >= RIGIDTAPPING_MIN_MAJOR_MM &&
        rec.major_dia_mm <= RIGIDTAPPING_MAX_MAJOR_MM)) {
    return err(
      `major dia ${rec.major_dia_mm} mm outside territory ` +
      `${RIGIDTAPPING_MIN_MAJOR_MM}..${RIGIDTAPPING_MAX_MAJOR_MM}`);
  }
  if (!(rec.pitch_mm >= RIGIDTAPPING_MIN_PITCH_MM &&
        rec.pitch_mm <= RIGIDTAPPING_MAX_PITCH_MM)) {
    return err(
      `pitch ${rec.pitch_mm} mm outside territory ` +
      `${RIGIDTAPPING_MIN_PITCH_MM}..${RIGIDTAPPING_MAX_PITCH_MM}`);
  }
  if (Math.abs(rec.hole_dia_mm - rec.minor_dia_mm) > 0.5) {
    return err(
      `hole dia D${rec.hole_dia_mm} is not the ${spec.thread} ` +
      `tap-drill D${rec.minor_dia_mm} (oversize/undersize hole — ` +
      `the tap would not form the thread)`);
  }
  if (!(rec.hole_depth_mm > 0 && rec.hole_depth_mm <= 200)) {
    return err(`hole depth ${rec.hole_depth_mm} mm outside territory`);
  }
  if (rec.hole_depth_mm / rec.major_dia_mm >
      RIGIDTAPPING_MAX_DEPTH_RATIO + 0.01) {
    return err(
      `hole depth ratio ${(rec.hole_depth_mm / rec.major_dia_mm).toFixed(2)} ` +
      `above territory ${RIGIDTAPPING_MAX_DEPTH_RATIO}`);
  }
  if (rec.start_depth_mm !== 0) {
    return err(
      `start depth ${rec.start_depth_mm} mm is not the opening face — ` +
      `pocket-floor rigid tapping is not flown (major-disc pocket-wall ` +
      `clearance unmeasured)`);
  }
  if (!(rec.thread_depth_mm >= 2 * rec.pitch_mm - 0.01)) {
    return err(
      `thread depth ${rec.thread_depth_mm} mm below two pitches ` +
      `(${2 * rec.pitch_mm} mm) — no full thread forms`);
  }
  if (Math.abs(rec.reversal_depth_mm -
        (rec.thread_depth_mm + rec.pitch_mm)) > 0.01) {
    return err(
      `reversal depth ${rec.reversal_depth_mm} mm is not thread depth ` +
      `${rec.thread_depth_mm} mm + one pitch ${rec.pitch_mm} mm ` +
      `(measured reversal)`);
  }
  if (rec.through) {
    // Through reversal lands at most at the far face
    // (never below the stock bottom): full thread to
    // reversal - one pitch, chamfer runout to the face.
    if (rec.reversal_depth_mm > rec.hole_depth_mm + 0.01) {
      return err(
        `through reversal depth ${rec.reversal_depth_mm} mm passes ` +
        `the far face at ${rec.hole_depth_mm} mm — the tap tip ` +
        `never reverses below the stock bottom`);
    }
  } else if (rec.reversal_depth_mm > rec.hole_depth_mm - 0.1) {
    return err(
      `reversal depth ${rec.reversal_depth_mm} mm reaches the blind ` +
      `hole floor at ${rec.hole_depth_mm} mm — over-deep record, ` +
      `the tap tip would strike the floor`);
  }
  if (Math.abs(rec.turns - rec.thread_depth_mm / rec.pitch_mm) > 0.01) {
    return err(
      `turns ${rec.turns} is not thread depth / pitch ` +
      `${(rec.thread_depth_mm / rec.pitch_mm).toFixed(3)}`);
  }
  if (Math.abs(rec.tap_dia_mm - rec.major_dia_mm) >
      RIGIDTAPPING_MATCH_TOL_MM) {
    return err(
      `tap dia ${rec.tap_dia_mm} mm does not match major dia ` +
      `${rec.major_dia_mm} mm (the recorded tap is the thread, ` +
      `never substituted)`);
  }
  if (Math.abs(rec.tap_pitch_mm - rec.pitch_mm) > 0.01) {
    return err(
      `tap pitch ${rec.tap_pitch_mm} mm does not match the ` +
      `${spec.thread} pitch ${rec.pitch_mm} mm — pitch mismatch, ` +
      `the tap would cross-thread`);
  }
  if (!(rec.tap_reach_mm >= rec.reversal_depth_mm - 0.01)) {
    return err(
      `tap reach ${rec.tap_reach_mm} mm does not cover the reversal ` +
      `depth ${rec.reversal_depth_mm} mm — reach short, the holder ` +
      `would collide with the opening face`);
  }
  if (!(rec.spindle_rpm >= RIGIDTAPPING_MIN_RPM &&
        rec.spindle_rpm <= RIGIDTAPPING_MAX_RPM)) {
    return err(
      `spindle ${rec.spindle_rpm} rpm outside recorded band ` +
      `${RIGIDTAPPING_MIN_RPM}..${RIGIDTAPPING_MAX_RPM}`);
  }
  const feedMin = rec.pitch_mm * rec.spindle_rpm;
  if (Math.abs(rec.feed_mm_min - feedMin) > 0.5) {
    return err(
      `feed ${rec.feed_mm_min} mm/min is not pitch x spindle ` +
      `${rec.pitch_mm} x ${rec.spindle_rpm} = ${feedMin} mm/min — ` +
      `feed/pitch sync broken, the tap would tear the thread`);
  }
  if (Math.abs(rec.feed_mm_s - rec.feed_mm_min / 60) > 0.01) {
    return err(
      `feed ${rec.feed_mm_s} mm/s is not feed_mm_min/60 ` +
      `${(rec.feed_mm_min / 60).toFixed(3)} mm/s`);
  }
  if (!(rec.edge_land_mm >= RIGIDTAPPING_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ` +
      `${RIGIDTAPPING_MIN_LAND_MM}`);
  }
  if (rec.edge === "bottom" && rec.through) {
    return err("bottom through hole is top work, not side-B");
  }
  return { record: rec };
}
