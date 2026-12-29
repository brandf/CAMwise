// Trochoidal slot milling with measured engagement
// (v428trochoidalslot) — one definition of the
// measured record and its validation, consumed by the
// classifier, the planner, the generator, the side-B
// synthesis, and the sim alike. Never fork these
// rules: a record the classifier emits is exactly the
// record the generator flies and the sim declares,
// and a hostile record (loop/pitch/engagement
// arithmetic wrong, tool not fitting the slot width)
// is no record everywhere — named, never guessed.
//
// Verify-first: a narrow slot wider than one tool
// diameter censuses as a generic pocket (full-width /
// generic clearing, engagement unmeasured); adaptive
// clearing controls area engagement with a morph
// spiral, not slot loops. This record is the measured
// trochoidal strategy for an axis-aligned rectangular
// slot: looping centre path of radius
// (slot_width - tool_dia)/2 advancing pitch_mm per
// revolution along the slot, so each revolution cuts
// a crescent pitch_mm thick — radial engagement
// pitch_mm (engagement_pct of tool dia) against the
// 100% of a full-width slot pass — plus a wall finish
// contour at the same levels. Slot dims measured from
// the solid; tool/pitch/stepdown from the recorded
// config/crib endmill only (never invented, no silent
// substitution). A bottom record (edge="bottom")
// flies only side-B in a ready flip, mirrored.

/** Tool/record match tolerance (mm). */
export const TROCHOIDALSLOT_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown slot and a neighbour/
 * profile edge (mm). */
export const TROCHOIDALSLOT_MIN_LAND_MM = 1.5;
/** Slot territory: length/width aspect bounds. */
export const TROCHOIDALSLOT_MIN_ASPECT = 3;
export const TROCHOIDALSLOT_MAX_ASPECT = 12;
/** Tool territory: slot width / tool dia bounds —
 * wider than one tool (loops exist) but narrow
 * enough that loops, not area clearing, govern. */
export const TROCHOIDALSLOT_MIN_WIDTH_RATIO = 1.4;
export const TROCHOIDALSLOT_MAX_WIDTH_RATIO = 3.5;

export interface TrochoidalSlotRecord {
  /** "top" opens on the top face; "bottom" opens on
   * the bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Slot rectangles [x0,y0,x1,y1], side-A frame; a
   * bottom record mirrors with its layer. Same width/
   * depth/tool/pitch merge into one layer. */
  slots_mm: [number, number, number, number][];
  /** Measured slot width (short side, mm). */
  slot_width_mm: number;
  /** Measured slot length (long side of the first /
   * longest slot, mm). */
  slot_length_mm: number;
  /** Measured slot depth from its opening (mm). */
  slot_depth_mm: number;
  /** Recorded endmill diameter (mm). */
  tool_dia_mm: number;
  /** (slot_width - tool_dia) / 2 — centre-path loop
   * radius; tool envelope reaches both long walls. */
  loop_radius_mm: number;
  /** Recorded loop pitch (advance per revolution,
   * mm), tool dia/10..dia/2.5. */
  pitch_mm: number;
  /** Largest actual pitch over the slots after
   * rounding the loop count (mm). */
  actual_pitch_mm: number;
  /** Total loop revolutions over all slots. */
  loop_count: number;
  /** Radial engagement = actual pitch (crescent
   * thickness per revolution, mm). */
  engagement_mm: number;
  /** engagement_mm / tool_dia_mm * 100. */
  engagement_pct: number;
  /** Full-width slot engagement (100% of tool dia). */
  full_width_engagement_pct: number;
  /** full_width - engagement_pct (percentage points). */
  engagement_reduction_pct: number;
  /** Recorded stepdown (mm), dia/8..dia. */
  stepdown_mm: number;
  /** ceil(depth / stepdown). */
  level_count: number;
  /** depth / level_count. */
  actual_stepdown_mm: number;
  /** Nearest slot edge to nearest profile edge. */
  edge_land_mm: number;
}

/** Loops for one slot: centres travel length-width
 * (first/last centre one half-width from the ends),
 * one loop per pitch of travel plus the first. */
export function trochoidalslotLoops(
  lengthMm: number, widthMm: number, pitchMm: number,
): { count: number; actualPitchMm: number } {
  const travel = Math.max(0, lengthMm - widthMm);
  const count = Math.max(2, Math.ceil(travel / pitchMm - 1e-9) + 1);
  return { count, actualPitchMm: travel / (count - 1) };
}

export function trochoidalslotLevels(
  depthMm: number, stepdownMm: number,
): number {
  return Math.max(1, Math.ceil(depthMm / stepdownMm - 1e-9));
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateTrochoidalSlotRecord(
  value: unknown,
): { record: TrochoidalSlotRecord } | { error: string } {
  const err = (m: string) => ({ error: `trochoidalslot record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (r.edge !== "top" && r.edge !== "bottom") {
    return err(`edge ${JSON.stringify(r.edge)} is not top/bottom`);
  }
  if (!Array.isArray(r.slots_mm) || r.slots_mm.length === 0 ||
      !r.slots_mm.every((s) => Array.isArray(s) && s.length === 4 &&
        s.every(finite) && s[2] > s[0] && s[3] > s[1])) {
    return err("slots_mm is not a non-empty slot rectangle list");
  }
  const nums = [
    "slot_width_mm", "slot_length_mm", "slot_depth_mm", "tool_dia_mm",
    "loop_radius_mm", "pitch_mm", "actual_pitch_mm", "engagement_mm",
    "engagement_pct", "full_width_engagement_pct",
    "engagement_reduction_pct", "stepdown_mm", "actual_stepdown_mm",
    "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (!Number.isInteger(r.loop_count) || (r.loop_count as number) < 2) {
    return err("loop_count is not an integer >= 2");
  }
  if (!Number.isInteger(r.level_count) || (r.level_count as number) < 1) {
    return err("level_count is not a positive integer");
  }
  const rec = r as unknown as TrochoidalSlotRecord;
  const W = rec.slot_width_mm;
  const D = rec.tool_dia_mm;
  if (!(W >= 4 && W <= 60)) return err(`slot width ${W} mm outside territory 4..60`);
  if (!(rec.slot_depth_mm >= 1 && rec.slot_depth_mm <= 60)) {
    return err(`slot depth ${rec.slot_depth_mm} mm outside territory 1..60`);
  }
  if (!(D >= 2 && D <= 25)) return err(`tool dia ${D} mm outside territory 2..25`);
  const ratio = W / D;
  if (!(ratio >= TROCHOIDALSLOT_MIN_WIDTH_RATIO - 0.01 &&
        ratio <= TROCHOIDALSLOT_MAX_WIDTH_RATIO + 0.01)) {
    return err(
      `slot width/tool dia ${ratio.toFixed(2)} outside trochoidal ` +
      `territory ${TROCHOIDALSLOT_MIN_WIDTH_RATIO}..` +
      `${TROCHOIDALSLOT_MAX_WIDTH_RATIO} (too narrow is full-width ` +
      `slotting, too wide is area clearing)`);
  }
  let totalLoops = 0;
  let maxActual = 0;
  let maxLength = 0;
  for (const s of rec.slots_mm) {
    const dx = s[2] - s[0];
    const dy = s[3] - s[1];
    const w = Math.min(dx, dy);
    const len = Math.max(dx, dy);
    if (Math.abs(w - W) > 0.05) {
      return err(`slot rect ${JSON.stringify(s)} width ${w.toFixed(2)} != slot width ${W}`);
    }
    const aspect = len / w;
    if (!(aspect >= TROCHOIDALSLOT_MIN_ASPECT - 0.01 &&
          aspect <= TROCHOIDALSLOT_MAX_ASPECT + 0.01)) {
      return err(
        `slot aspect ${aspect.toFixed(2)} outside territory ` +
        `${TROCHOIDALSLOT_MIN_ASPECT}..${TROCHOIDALSLOT_MAX_ASPECT}`);
    }
    const loops = trochoidalslotLoops(len, w, rec.pitch_mm);
    totalLoops += loops.count;
    maxActual = Math.max(maxActual, loops.actualPitchMm);
    maxLength = Math.max(maxLength, len);
  }
  if (Math.abs(rec.slot_length_mm - maxLength) > 0.05) {
    return err(`slot length ${rec.slot_length_mm} != longest slot ${maxLength.toFixed(2)}`);
  }
  const loopR = (W - D) / 2;
  if (Math.abs(rec.loop_radius_mm - loopR) > 0.01) {
    return err(`loop radius ${rec.loop_radius_mm} != (width-dia)/2 ${loopR.toFixed(3)}`);
  }
  if (!(rec.pitch_mm >= D / 10 - 0.01 && rec.pitch_mm <= D / 2.5 + 0.01)) {
    return err(
      `loop pitch ${rec.pitch_mm} mm outside dia/10..dia/2.5 ` +
      `(${(D / 10).toFixed(2)}..${(D / 2.5).toFixed(2)}); engagement ` +
      `outside 10..40% of tool dia`);
  }
  if (rec.loop_count !== totalLoops) {
    return err(`loop count ${rec.loop_count} != measured loops ${totalLoops}`);
  }
  if (Math.abs(rec.actual_pitch_mm - maxActual) > 0.01) {
    return err(
      `actual pitch ${rec.actual_pitch_mm} != measured ${maxActual.toFixed(3)}`);
  }
  if (Math.abs(rec.engagement_mm - rec.actual_pitch_mm) > 0.01) {
    return err(
      `engagement ${rec.engagement_mm} mm != actual pitch ` +
      `${rec.actual_pitch_mm} mm (crescent per revolution)`);
  }
  const pct = (rec.engagement_mm / D) * 100;
  if (Math.abs(rec.engagement_pct - pct) > 0.5) {
    return err(`engagement ${rec.engagement_pct}% != pitch/dia ${pct.toFixed(2)}%`);
  }
  if (Math.abs(rec.full_width_engagement_pct - 100) > 0.01) {
    return err(`full-width engagement ${rec.full_width_engagement_pct}% != 100%`);
  }
  if (Math.abs(rec.engagement_reduction_pct -
        (100 - rec.engagement_pct)) > 0.5) {
    return err(
      `engagement reduction ${rec.engagement_reduction_pct} != ` +
      `100 - engagement ${(100 - rec.engagement_pct).toFixed(2)}`);
  }
  if (!(rec.stepdown_mm >= D / 8 - 0.01 && rec.stepdown_mm <= D + 0.01)) {
    return err(`stepdown ${rec.stepdown_mm} mm outside dia/8..dia`);
  }
  const levels = trochoidalslotLevels(rec.slot_depth_mm, rec.stepdown_mm);
  if (rec.level_count !== levels) {
    return err(`level count ${rec.level_count} != ceil(depth/stepdown) ${levels}`);
  }
  if (Math.abs(rec.actual_stepdown_mm -
        rec.slot_depth_mm / rec.level_count) > 0.01) {
    return err(
      `actual stepdown ${rec.actual_stepdown_mm} != depth/levels ` +
      `${(rec.slot_depth_mm / rec.level_count).toFixed(3)}`);
  }
  if (!(rec.edge_land_mm >= TROCHOIDALSLOT_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ${TROCHOIDALSLOT_MIN_LAND_MM}`);
  }
  return { record: rec };
}
