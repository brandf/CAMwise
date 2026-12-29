// Onion-skin profile holding (v428onionskin) — one
// definition of the measured record and its
// validation, consumed by the classifier, the
// planner, the generator, the layout translation,
// and the sim alike. Never fork these rules: a
// record the classifier emits is exactly the record
// the generator flies and the sim checks, and a
// hostile record (skin/sever arithmetic wrong, skin
// outside territory, tool outside territory) is no
// record everywhere — named, never guessed.
//
// Verify-first: a through-profile part on sheet
// stock is held by tabs only — the generator rides
// tab height over each tab span on the bottom
// traversal, leaving tab witness marks on the edge,
// and the part can shift on final sever. This
// record is the measured alternative: the profile
// pass stops skin_mm above the stock bottom (the
// onion skin holds the part around the whole
// perimeter, no tab witness), tabs are replaced
// (never both silently), and a final sever pass at
// full depth flies last. Perimeter/stock thickness
// measured from the solid; skin from the recorded
// config skin_mm or the measured rule
// clamp(depth/20, 0.4, 1.0); tool from the recorded
// config/crib endmill only (never invented, no
// silent substitution). The profile defers to side
// B last in a ready flip and skin+sever fly there;
// no flip, it flies side A.

/** Tool/record match tolerance (mm). */
export const ONIONSKIN_MATCH_TOL_MM = 0.05;
/** Skin territory (mm). */
export const ONIONSKIN_MIN_SKIN_MM = 0.3;
export const ONIONSKIN_MAX_SKIN_MM = 2.0;
/** Stock thickness territory (mm): below 3 the skin
 * is too large a fraction to hold, above 60 the
 * profile is not sheet stock. */
export const ONIONSKIN_MIN_DEPTH_MM = 3;
export const ONIONSKIN_MAX_DEPTH_MM = 60;
/** Profile perimeter territory (mm). */
export const ONIONSKIN_MIN_PERIMETER_MM = 80;
export const ONIONSKIN_MAX_PERIMETER_MM = 4000;

/** Measured skin rule when no skin_mm is recorded:
 * 5% of stock thickness, clamped 0.4..1.0 mm. */
export function onionskinSkinMm(depthMm: number): number {
  return Math.min(1.0, Math.max(0.4, depthMm / 20));
}

export interface OnionSkinRecord {
  /** Profile outline bbox [x0,y0,x1,y1], sheet frame. */
  bbox_mm: [number, number, number, number];
  /** Measured closed profile perimeter (mm) — the
   * holding length of the skin. */
  perimeter_mm: number;
  /** Measured stock/part thickness (mm). */
  depth_mm: number;
  /** Recorded profile endmill diameter (mm). */
  tool_dia_mm: number;
  /** Onion skin left by the profile pass (mm),
   * 0.3..2.0 and at most depth/4. */
  skin_mm: number;
  /** Profile pass depth: depth - skin (mm). */
  profile_depth_mm: number;
  /** Sever pass depth: full depth (mm). */
  sever_depth_mm: number;
  /** Sever increment below the skin pass = skin (mm). */
  sever_increment_mm: number;
  /** skin / depth. */
  skin_ratio: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateOnionSkinRecord(
  value: unknown,
): { record: OnionSkinRecord } | { error: string } {
  const err = (m: string) => ({ error: `onionskin record ${m}` });
  if (!value || typeof value !== "object") return err("missing");
  const r = value as Record<string, unknown>;
  if (!Array.isArray(r.bbox_mm) || r.bbox_mm.length !== 4 ||
      !r.bbox_mm.every(finite) ||
      !(r.bbox_mm[2] > r.bbox_mm[0] && r.bbox_mm[3] > r.bbox_mm[1])) {
    return err("bbox_mm is not a finite profile bbox");
  }
  const nums = [
    "perimeter_mm", "depth_mm", "tool_dia_mm", "skin_mm",
    "profile_depth_mm", "sever_depth_mm", "sever_increment_mm",
    "skin_ratio",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  const rec = r as unknown as OnionSkinRecord;
  if (!(rec.perimeter_mm >= ONIONSKIN_MIN_PERIMETER_MM &&
        rec.perimeter_mm <= ONIONSKIN_MAX_PERIMETER_MM)) {
    return err(
      `perimeter ${rec.perimeter_mm} mm outside territory ` +
      `${ONIONSKIN_MIN_PERIMETER_MM}..${ONIONSKIN_MAX_PERIMETER_MM}`);
  }
  if (!(rec.depth_mm >= ONIONSKIN_MIN_DEPTH_MM &&
        rec.depth_mm <= ONIONSKIN_MAX_DEPTH_MM)) {
    return err(
      `stock depth ${rec.depth_mm} mm outside territory ` +
      `${ONIONSKIN_MIN_DEPTH_MM}..${ONIONSKIN_MAX_DEPTH_MM} ` +
      `(thin stock cannot carry a skin)`);
  }
  if (!(rec.tool_dia_mm >= 2 && rec.tool_dia_mm <= 25)) {
    return err(`tool dia ${rec.tool_dia_mm} mm outside territory 2..25`);
  }
  const bb = rec.bbox_mm;
  const minSide = Math.min(bb[2] - bb[0], bb[3] - bb[1]);
  if (minSide < 2 * rec.tool_dia_mm - 0.01) {
    return err(
      `profile min side ${minSide.toFixed(2)} mm below 2x tool dia ` +
      `${rec.tool_dia_mm} mm (tool too large for the part)`);
  }
  if (!(rec.skin_mm >= ONIONSKIN_MIN_SKIN_MM - 0.001 &&
        rec.skin_mm <= ONIONSKIN_MAX_SKIN_MM + 0.001)) {
    return err(
      `skin ${rec.skin_mm} mm outside territory ` +
      `${ONIONSKIN_MIN_SKIN_MM}..${ONIONSKIN_MAX_SKIN_MM}`);
  }
  if (rec.skin_mm > rec.depth_mm / 4 + 0.001) {
    return err(
      `skin ${rec.skin_mm} mm above depth/4 ` +
      `${(rec.depth_mm / 4).toFixed(2)} mm (skin too thick to sever)`);
  }
  if (Math.abs(rec.profile_depth_mm -
        (rec.depth_mm - rec.skin_mm)) > 0.01) {
    return err(
      `profile depth ${rec.profile_depth_mm} != depth-skin ` +
      `${(rec.depth_mm - rec.skin_mm).toFixed(3)}`);
  }
  if (Math.abs(rec.sever_depth_mm - rec.depth_mm) > 0.01) {
    return err(
      `sever depth ${rec.sever_depth_mm} != stock depth ${rec.depth_mm}`);
  }
  if (Math.abs(rec.sever_increment_mm - rec.skin_mm) > 0.01) {
    return err(
      `sever increment ${rec.sever_increment_mm} != skin ${rec.skin_mm}`);
  }
  if (Math.abs(rec.skin_ratio - rec.skin_mm / rec.depth_mm) > 0.001) {
    return err(
      `skin ratio ${rec.skin_ratio} != skin/depth ` +
      `${(rec.skin_mm / rec.depth_mm).toFixed(4)}`);
  }
  return { record: rec };
}
