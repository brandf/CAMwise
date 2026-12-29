// Precision reaming after drill (v428reamerfinish) —
// one definition of the measured record and its
// validation, consumed by the classifier, the planner,
// the generator, the side-B synthesis, and the sim
// alike. Never fork these rules: a record the
// classifier emits is exactly the record the generator
// flies and the sim declares, and a hostile record
// (reamer not the hole dia, drill leaving no/excess
// stock, stock arithmetic wrong) is no record
// everywhere — named, never guessed.
//
// Verify-first: no reamer/reaming existed — holes
// drilled at final dia and left as-drilled, size/finish
// unmeasured against a fit tolerance. This record is
// the measured two-tool sequence: drill UNDERSIZE
// leaving a radial stock allowance in the measured
// band, then a recorded reamer of exactly the hole dia
// flies the finish pass to the measured floor. Tool
// data never invented: the reamer is recorded config
// dia_mm or a crib reamer RM<dia>; an endmill/drill is
// never substituted. Distinct from spotdrill (entry
// prep before the drill — composes, never replaced),
// peckdrill (deep-hole cycle), thread milling
// (modeled thread), helicalbore (endmill interpolation
// of a wider bore), countersink/counterbore (modeled
// finished features): those controls never
// double-fly. A bottom record (edge="bottom") flies
// only side-B in a ready flip, mirrored through the
// flip datum.

/** Tool/record match tolerance (mm). */
export const REAMERFINISH_MATCH_TOL_MM = 0.05;
/** Minimum land between a flown hole disc and a
 * neighbour/profile edge (mm). */
export const REAMERFINISH_MIN_LAND_MM = 1.5;
/** Hole territory: diameter bounds (mm). Wider holes
 * are bore/helical territory — a silent control. */
export const REAMERFINISH_MIN_HOLE_DIA_MM = 3;
export const REAMERFINISH_MAX_HOLE_DIA_MM = 12;
/** Radial stock allowance band (mm per side): below
 * the floor the reamer rubs on drill marks, above
 * the ceiling it is a roughing cut, not a finish. */
export const REAMERFINISH_MIN_STOCK_MM = 0.05;
export const REAMERFINISH_MAX_STOCK_MM = 0.4;
/** Default radial stock when neither drill dia nor
 * stock is recorded (mm per side). */
export const REAMERFINISH_DEFAULT_STOCK_MM = 0.15;

export interface ReamerFinishRecord {
  /** "top" opens on the top face (or a pocket floor
   * start_depth below it); "bottom" opens on the
   * bottom face and flies only side-B. */
  edge: "top" | "bottom";
  /** Hole centres, side-A frame; a bottom record
   * mirrors with its layer. */
  centres_mm: [number, number][];
  /** Measured final hole diameter (mm). */
  hole_dia_mm: number;
  /** Measured hole depth from its opening (mm). */
  hole_depth_mm: number;
  /** Opening offset below the opening face (pocket
   * floor depth; 0 from the face itself). */
  start_depth_mm: number;
  /** Undersize drill diameter (mm): the drill layer
   * flies exactly this, leaving the stock. */
  drill_dia_mm: number;
  /** Recorded reamer diameter (mm); must equal the
   * hole dia — the reamer IS the final size. */
  reamer_dia_mm: number;
  /** Radial stock allowance (mm per side):
   * (reamer_dia_mm - drill_dia_mm) / 2. */
  radial_stock_mm: number;
  /** True when the hole passes through the part. */
  through: boolean;
  /** Nearest hole-disc edge to nearest profile edge. */
  edge_land_mm: number;
}

const finite = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

export function validateReamerFinishRecord(
  value: unknown,
): { record: ReamerFinishRecord } | { error: string } {
  const err = (m: string) => ({ error: `reamerfinish record ${m}` });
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
    "hole_dia_mm", "hole_depth_mm", "start_depth_mm", "drill_dia_mm",
    "reamer_dia_mm", "radial_stock_mm", "edge_land_mm",
  ] as const;
  for (const k of nums) if (!finite(r[k])) return err(`${k} is not finite`);
  if (typeof r.through !== "boolean") return err("through is not boolean");
  const rec = r as unknown as ReamerFinishRecord;
  if (!(rec.hole_dia_mm >= REAMERFINISH_MIN_HOLE_DIA_MM &&
        rec.hole_dia_mm <= REAMERFINISH_MAX_HOLE_DIA_MM)) {
    return err(
      `hole dia ${rec.hole_dia_mm} mm outside territory ` +
      `${REAMERFINISH_MIN_HOLE_DIA_MM}..${REAMERFINISH_MAX_HOLE_DIA_MM}`);
  }
  if (!(rec.hole_depth_mm > 0 && rec.hole_depth_mm <= 200)) {
    return err(`hole depth ${rec.hole_depth_mm} mm outside territory`);
  }
  if (!(rec.start_depth_mm >= 0 && rec.start_depth_mm <= 200)) {
    return err(`start depth ${rec.start_depth_mm} mm outside territory`);
  }
  if (Math.abs(rec.reamer_dia_mm - rec.hole_dia_mm) >
      REAMERFINISH_MATCH_TOL_MM) {
    return err(
      `reamer dia ${rec.reamer_dia_mm} mm does not match hole dia ` +
      `${rec.hole_dia_mm} mm (the recorded reamer is the final ` +
      `size, never substituted)`);
  }
  const stock = (rec.reamer_dia_mm - rec.drill_dia_mm) / 2;
  if (Math.abs(rec.radial_stock_mm - stock) > 0.01) {
    return err(
      `radial stock ${rec.radial_stock_mm} mm != (reamer-drill)/2 ` +
      `${stock.toFixed(3)} mm`);
  }
  if (!(stock >= REAMERFINISH_MIN_STOCK_MM - 0.01 &&
        stock <= REAMERFINISH_MAX_STOCK_MM + 0.01)) {
    return err(
      `radial stock allowance ${stock.toFixed(3)} mm outside ` +
      `measured band ${REAMERFINISH_MIN_STOCK_MM}..` +
      `${REAMERFINISH_MAX_STOCK_MM} mm (drill dia ` +
      `${rec.drill_dia_mm} mm leaves ` +
      `${stock < REAMERFINISH_MIN_STOCK_MM ? "no stock to ream" : "a roughing cut, not a finish"})`);
  }
  if (!(rec.edge_land_mm >= REAMERFINISH_MIN_LAND_MM - 0.01)) {
    return err(
      `edge land ${rec.edge_land_mm} mm below ` +
      `${REAMERFINISH_MIN_LAND_MM}`);
  }
  if (rec.edge === "bottom" && rec.through) {
    return err("bottom through hole is top work, not side-B");
  }
  return { record: rec };
}
